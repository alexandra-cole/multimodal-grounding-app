"""SSE protocol, chunk-split tag parsing and coordinate normalization tests."""

import json

import pytest

from src.multimodal_engine import MOCK_RESPONSE, BoxTagParser, analyze_stream, get_settings
from src.media_processor import process_image
from src.schemas import GroundedBox

from .helpers import make_image_bytes

TAG = "<box label='Cracked support beam' ymin='120' xmin='45' ymax='380' xmax='410' severity='HIGH' />"


def parse_sse(body: str) -> list[tuple[str, dict]]:
    """Minimal SSE parser: returns (event, json-data) pairs, ignoring pings."""
    events = []
    for block in body.replace("\r\n", "\n").split("\n\n"):
        name, data = "message", []
        for line in block.split("\n"):
            if line.startswith("event:"):
                name = line[6:].strip()
            elif line.startswith("data:"):
                data.append(line[5:].lstrip())
        if data:
            events.append((name, json.loads("\n".join(data))))
    return events


# --- Test 3: SSE Event Formatting -------------------------------------------


async def test_analyze_endpoint_streams_text_and_box_events():
    httpx = pytest.importorskip("httpx")
    from src.main import app

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test", timeout=30) as client:
        files = {"image": ("site.jpg", make_image_bytes((1200, 900)), "image/jpeg")}
        resp = await client.post("/api/analyze", files=files, data={"query": "find damage"})

    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("text/event-stream")
    assert "event: text" in resp.text
    assert "event: box" in resp.text

    events = parse_sse(resp.text)
    names = [e for e, _ in events]
    assert names[0] == "meta"
    assert names[-1] == "done"
    assert "telemetry" in names
    boxes = [d for e, d in events if e == "box"]
    assert len(boxes) == 3
    assert {"label", "ymin", "xmin", "ymax", "xmax", "severity", "box_2d"} <= boxes[0].keys()
    # Raw tags must never leak into the text stream.
    text = "".join(d["delta"] for e, d in events if e == "text")
    assert "<box" not in text and "/>" not in text


async def test_analyze_endpoint_rejects_non_image():
    httpx = pytest.importorskip("httpx")
    from src.main import app

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        files = {"image": ("notes.txt", b"hello", "text/plain")}
        resp = await client.post("/api/analyze", files=files)
    assert resp.status_code == 415


async def test_event_generator_order_with_audio():
    from src.media_processor import prepare_audio

    image = process_image(make_image_bytes())
    audio = prepare_audio(b"\x1a\x45\xdf\xa3" + b"\x00" * 64, "audio/webm", None)
    events = [ev async for ev in analyze_stream(image, None, audio, get_settings())]
    assert events[0].event == "meta" and "transcription" in events[0].data
    assert events[-1].event == "done"
    telemetry = next(ev for ev in events if ev.event == "telemetry").data
    assert telemetry["transcription_ms"] is not None
    assert telemetry["ttft_ms"] is not None
    assert telemetry["total_ms"] >= telemetry["ttft_ms"]
    sse = events[1].to_sse()
    assert sse["event"] == "meta" and json.loads(sse["data"])


# --- Buffer splitting in chunked SSE parsing --------------------------------


@pytest.mark.parametrize("split", range(1, len(TAG)))
def test_tag_split_at_every_position_still_parses(split):
    parser = BoxTagParser()
    stream = "Finding: " + TAG + " done."
    pieces = [stream[: 9 + split], stream[9 + split :]]
    out = []
    for p in pieces:
        out += parser.feed(p)
    out += parser.flush()

    boxes = [p for k, p in out if k == "box"]
    text = "".join(p for k, p in out if k == "text")
    assert len(boxes) == 1
    assert boxes[0].label == "Cracked support beam"
    assert boxes[0].box_2d == [120, 45, 380, 410]
    assert text == "Finding:  done."


def test_single_character_stream():
    parser = BoxTagParser()
    out = []
    for ch in MOCK_RESPONSE:
        out += parser.feed(ch)
    out += parser.flush()
    assert len([p for k, p in out if k == "box"]) == 3


def test_lone_angle_bracket_text_is_released():
    parser = BoxTagParser()
    out = parser.feed("a < b and x<y ") + parser.flush()
    assert "".join(p for _, p in out) == "a < b and x<y "


def test_malformed_tag_is_dropped_not_crashing():
    parser = BoxTagParser()
    out = parser.feed("x <box label='bad' ymin='abc' /> y") + parser.flush()
    assert [k for k, _ in out] == ["text", "text"]


# --- Test 4: Coordinate Normalization ---------------------------------------


async def test_streamed_boxes_are_within_0_1000():
    image = process_image(make_image_bytes())
    events = [ev async for ev in analyze_stream(image, "find damage", None, get_settings())]
    boxes = [ev.data for ev in events if ev.event == "box"]
    assert boxes
    for b in boxes:
        assert 0 <= b["ymin"] < b["ymax"] <= 1000
        assert 0 <= b["xmin"] < b["xmax"] <= 1000


def test_out_of_range_coordinates_are_clamped():
    box = GroundedBox(label="edge", ymin=-25, xmin=12.6, ymax=1004, xmax=1200, severity="critical")
    assert box.box_2d == [0, 13, 1000, 1000]
    assert box.severity == "HIGH"


def test_swapped_corners_are_reordered():
    box = GroundedBox(label="swap", ymin=600, xmin=500, ymax=100, xmax=200)
    assert box.box_2d == [100, 200, 600, 500]
