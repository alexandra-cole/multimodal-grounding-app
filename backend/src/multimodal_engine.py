"""VLM prompt formatting, Whisper transcription and the async SSE generator.

Flow for one request:
    audio (optional) -> Whisper -> textual intent
    intent + base64 image -> VLM (streamed)
    token deltas -> BoxTagParser -> `text` events + `box` events
"""

from __future__ import annotations

import asyncio
import logging
import os
import re
import time
from collections.abc import AsyncIterator
from contextlib import aclosing
from dataclasses import dataclass

from pydantic import ValidationError

from .media_processor import AudioPayload, ProcessedImage
from .schemas import GroundedBox, StreamEvent, Telemetry

log = logging.getLogger("grounding.engine")

GEMINI_OPENAI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai/"
DEFAULT_INTENT = (
    "Identify the most important regions in this image (damage, defects, anomalies "
    "or key UI elements), explain what you see and rate the severity of each."
)

SYSTEM_PROMPT = """You are a visual inspection assistant that grounds every finding in the image.

Answer in concise Markdown: a one-line summary, then a short bullet per finding, then an overall assessment.

For EACH key entity you mention, emit exactly one self-closing tag on its own line, immediately after the bullet that describes it:
<box label='short label' ymin='0-1000' xmin='0-1000' ymax='0-1000' xmax='0-1000' severity='LOW|MED|HIGH' />

Rules for tags:
- Coordinates are integers normalized to 0-1000 relative to the full image: y is measured from the top edge, x from the left edge.
- ymin < ymax and xmin < xmax. The box must tightly enclose the entity.
- severity is exactly one of LOW, MED, HIGH.
- Never wrap tags in code fences or backticks. Never output JSON.
- Emit at most 8 tags. If nothing matches the request, say so and emit no tags."""


# ---------------------------------------------------------------------------
# Settings
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class EngineSettings:
    provider: str
    vlm_model: str
    whisper_model: str
    openai_api_key: str | None
    vlm_api_key: str | None
    vlm_base_url: str | None
    mock: bool


def get_settings() -> EngineSettings:
    """Read configuration from the environment at call time (test-friendly)."""
    provider = os.getenv("VLM_PROVIDER", "openai").strip().lower()
    openai_key = os.getenv("OPENAI_API_KEY") or None
    if openai_key and openai_key.startswith("your_"):
        openai_key = None

    if provider == "gemini":
        vlm_key = os.getenv("GEMINI_API_KEY") or None
        base_url: str | None = GEMINI_OPENAI_BASE_URL
        default_model = "gemini-2.5-flash"
    else:
        provider = "openai"
        vlm_key = openai_key
        base_url = None
        default_model = "gpt-4o"

    mock_flag = os.getenv("MOCK_MODE", "0").strip().lower() in {"1", "true", "yes"}
    return EngineSettings(
        provider=provider,
        vlm_model=os.getenv("VLM_MODEL") or default_model,
        whisper_model=os.getenv("WHISPER_MODEL", "whisper-1"),
        openai_api_key=openai_key,
        vlm_api_key=vlm_key,
        vlm_base_url=base_url,
        mock=mock_flag or not vlm_key,
    )


# ---------------------------------------------------------------------------
# Streaming tag parser
# ---------------------------------------------------------------------------

_TAG_START = re.compile(r"<box(?=[\s/>])", re.IGNORECASE)
_ATTR = re.compile(r"""(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+))""")
_OPEN_LITERAL = "<box"
MAX_TAG_CHARS = 400  # a tag longer than this is not a tag; flush it as text


class BoxTagParser:
    """Incrementally splits a token stream into text and completed <box/> tags.

    VLM token boundaries are arbitrary: one chunk may end with
    ``<box label='crack' ymin='1`` and the next start with ``00' ... />``.
    Running a regex on each raw chunk therefore misses or corrupts boxes.
    Instead we keep an accumulating buffer and only release:
      * text that cannot be the start of a tag, and
      * tags whose closing ``>`` has arrived.
    """

    def __init__(self) -> None:
        self._buf = ""
        self._next_id = 1

    def feed(self, chunk: str) -> list[tuple[str, str | GroundedBox]]:
        self._buf += chunk
        out: list[tuple[str, str | GroundedBox]] = []

        while self._buf:
            match = _TAG_START.search(self._buf)
            if match is None:
                hold = self._partial_open_len(self._buf)
                emit = self._buf[: len(self._buf) - hold]
                if emit:
                    out.append(("text", emit))
                self._buf = self._buf[len(self._buf) - hold :]
                break

            start = match.start()
            if start > 0:
                out.append(("text", self._buf[:start]))
                self._buf = self._buf[start:]

            end = self._buf.find(">")
            if end == -1:
                if len(self._buf) > MAX_TAG_CHARS:
                    out.append(("text", self._buf))
                    self._buf = ""
                break  # wait for the rest of the tag

            tag, self._buf = self._buf[: end + 1], self._buf[end + 1 :]
            box = self._parse_tag(tag)
            if box is not None:
                out.append(("box", box))

        return out

    def flush(self) -> list[tuple[str, str | GroundedBox]]:
        """Release whatever is left when the stream ends."""
        rest, self._buf = self._buf, ""
        if not rest:
            return []
        if _TAG_START.match(rest):
            box = self._parse_tag(rest if rest.rstrip().endswith(">") else rest + "/>")
            return [("box", box)] if box else []
        return [("text", rest)]

    @staticmethod
    def _partial_open_len(buf: str) -> int:
        """Length of a trailing fragment that could still grow into '<box'."""
        for k in range(min(len(_OPEN_LITERAL), len(buf)), 0, -1):
            if buf[-k:].lower() == _OPEN_LITERAL[:k]:
                return k
        return 0

    def _parse_tag(self, tag: str) -> GroundedBox | None:
        attrs: dict[str, str] = {}
        for name, dq, sq, bare in _ATTR.findall(tag):
            attrs[name.lower()] = dq or sq or bare
        try:
            box = GroundedBox(
                id=self._next_id,
                label=attrs.get("label", "region"),
                ymin=float(attrs["ymin"]),
                xmin=float(attrs["xmin"]),
                ymax=float(attrs["ymax"]),
                xmax=float(attrs["xmax"]),
                severity=attrs.get("severity", "MED"),
            )
        except (KeyError, ValueError, ValidationError) as exc:
            log.warning("Dropping malformed box tag %r: %s", tag[:120], exc)
            return None
        if box.ymax - box.ymin < 1 or box.xmax - box.xmin < 1:
            log.warning("Dropping zero-area box %r", tag[:120])
            return None
        self._next_id += 1
        return box


# ---------------------------------------------------------------------------
# Model calls
# ---------------------------------------------------------------------------


def build_user_text(intent: str, image: ProcessedImage) -> str:
    return (
        f"User request: {intent}\n\n"
        f"The image is {image.width}x{image.height} pixels (width x height). "
        "Remember: coordinates are normalized 0-1000, not pixels."
    )


def build_messages(intent: str, image: ProcessedImage) -> list[dict]:
    return [
        {"role": "system", "content": SYSTEM_PROMPT},
        {
            "role": "user",
            "content": [
                {"type": "text", "text": build_user_text(intent, image)},
                {"type": "image_url", "image_url": {"url": image.data_url, "detail": "high"}},
            ],
        },
    ]


async def transcribe_audio(audio: AudioPayload, settings: EngineSettings) -> str:
    if settings.mock or not settings.openai_api_key:
        await asyncio.sleep(0.3)
        return "Highlight the damaged areas in this image and rate the severity of each one."

    from openai import AsyncOpenAI

    client = AsyncOpenAI(api_key=settings.openai_api_key)
    try:
        result = await client.audio.transcriptions.create(
            model=settings.whisper_model,
            file=audio.as_openai_file(),  # ("audio.webm", bytes, "audio/webm")
        )
    finally:
        await client.close()
    return (result.text or "").strip()


async def stream_vlm(intent: str, image: ProcessedImage, settings: EngineSettings) -> AsyncIterator[str]:
    """Yield raw token deltas from the vision-language model."""
    if settings.mock:
        async for piece in mock_token_stream():
            yield piece
        return

    from openai import AsyncOpenAI

    client = AsyncOpenAI(api_key=settings.vlm_api_key, base_url=settings.vlm_base_url)
    stream = await client.chat.completions.create(
        model=settings.vlm_model,
        messages=build_messages(intent, image),
        stream=True,
        temperature=0.2,
        max_tokens=1200,
    )
    try:
        async for chunk in stream:
            if not chunk.choices:
                continue
            delta = chunk.choices[0].delta.content
            if delta:
                yield delta
    finally:
        # Runs on normal completion AND when the browser disconnects
        # (CancelledError), so the upstream HTTP stream is never leaked.
        await stream.close()
        await client.close()


MOCK_RESPONSE = """**Summary:** Demo mode (no API key configured) — these regions are illustrative, not real detections.

- **Primary finding** in the upper-left area appears to be the most significant issue.
<box label='Demo: primary finding' ymin='120' xmin='45' ymax='380' xmax='410' severity='HIGH' />
- **Secondary finding** near the center shows moderate wear.
<box label='Demo: secondary finding' ymin='420' xmin='380' ymax='640' xmax='700' severity='MED' />
- **Minor finding** toward the lower right is cosmetic.
<box label='Demo: minor finding' ymin='700' xmin='720' ymax='930' xmax='960' severity='LOW' />

**Overall assessment:** Add an OPENAI_API_KEY to backend/.env to run real grounding.
"""


async def mock_token_stream(chunk_size: int = 7, delay: float = 0.02) -> AsyncIterator[str]:
    """Fixed-width chunks, so tags are deliberately split mid-attribute."""
    for i in range(0, len(MOCK_RESPONSE), chunk_size):
        if delay:
            await asyncio.sleep(delay)
        yield MOCK_RESPONSE[i : i + chunk_size]


# ---------------------------------------------------------------------------
# The SSE event generator
# ---------------------------------------------------------------------------


async def analyze_stream(
    image: ProcessedImage,
    query: str | None,
    audio: AudioPayload | None,
    settings: EngineSettings | None = None,
    preprocess_ms: float = 0.0,
) -> AsyncIterator[StreamEvent]:
    settings = settings or get_settings()
    t0 = time.perf_counter()
    telemetry = Telemetry(
        image_width=image.width,
        image_height=image.height,
        model=settings.vlm_model if not settings.mock else "mock",
        mock=settings.mock,
    )

    def ms_since(start: float) -> float:
        return round((time.perf_counter() - start) * 1000, 1)

    try:
        transcription: str | None = None
        if audio is not None:
            t_audio = time.perf_counter()
            transcription = await transcribe_audio(audio, settings)
            telemetry.transcription_ms = ms_since(t_audio)
            yield StreamEvent(
                event="meta",
                data={"transcription": transcription, "transcription_ms": telemetry.transcription_ms},
            )

        parts = [p.strip() for p in (query, transcription) if p and p.strip()]
        intent = " ".join(parts) or DEFAULT_INTENT

        yield StreamEvent(
            event="meta",
            data={
                "intent": intent,
                "model": telemetry.model,
                "mock": settings.mock,
                "image": {
                    "width": image.width,
                    "height": image.height,
                    "original_width": image.original_width,
                    "original_height": image.original_height,
                },
                "preprocess_ms": round(preprocess_ms, 1),
            },
        )

        parser = BoxTagParser()
        # aclosing() guarantees the upstream generator's `finally` runs even
        # if this generator is cancelled mid-stream.
        async with aclosing(stream_vlm(intent, image, settings)) as tokens:
            async for delta in tokens:
                if telemetry.ttft_ms is None:
                    telemetry.ttft_ms = ms_since(t0)
                for kind, payload in parser.feed(delta):
                    yield _to_event(kind, payload)
        for kind, payload in parser.flush():
            yield _to_event(kind, payload)

    except asyncio.CancelledError:
        log.info("Client disconnected; stream cancelled.")
        raise
    except Exception as exc:  # surface failures to the UI instead of a dead stream
        log.exception("Analysis failed")
        yield StreamEvent(event="error", data={"message": _friendly_error(exc)})

    telemetry.total_ms = ms_since(t0)
    yield StreamEvent(event="telemetry", data=telemetry.model_dump())
    yield StreamEvent(event="done", data={"ok": True})


def _to_event(kind: str, payload: str | GroundedBox) -> StreamEvent:
    if isinstance(payload, GroundedBox):
        return StreamEvent(event="box", data={**payload.model_dump(), "box_2d": payload.box_2d})
    return StreamEvent(event="text", data={"delta": payload})


def _friendly_error(exc: Exception) -> str:
    name = type(exc).__name__
    msg = str(exc)
    if "401" in msg or "AuthenticationError" in name:
        return "The API key was rejected. Check OPENAI_API_KEY in backend/.env."
    if "429" in msg or "RateLimit" in name:
        return "Rate limited by the model provider. Wait a moment and try again."
    return f"{name}: {msg[:300]}"
