"""Image and audio pre-processing.

Everything here is synchronous, CPU-bound work. The API layer calls it through
``asyncio.to_thread`` so Pillow never blocks the event loop.
"""

from __future__ import annotations

import base64
import io
import os
from dataclasses import dataclass

from PIL import Image, ImageOps, UnidentifiedImageError

DEFAULT_MAX_EDGE = int(os.getenv("MAX_IMAGE_EDGE", "2048"))
MAX_UPLOAD_BYTES = 20 * 1024 * 1024  # 20 MB hard cap on raw uploads
ALLOWED_IMAGE_FORMATS = {"JPEG", "PNG", "WEBP"}

# Browser MediaRecorder output -> the filename extension Whisper expects.
# Whisper infers the container from the extension, so a WebM/Opus blob sent as
# "audio.wav" (or with no name at all) is rejected with a 400.
AUDIO_EXTENSIONS: dict[str, str] = {
    "audio/webm": "webm",
    "video/webm": "webm",
    "audio/ogg": "ogg",
    "audio/mp4": "m4a",
    "audio/x-m4a": "m4a",
    "audio/aac": "m4a",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/wave": "wav",
}
WHISPER_EXTENSIONS = {"flac", "m4a", "mp3", "mp4", "mpeg", "mpga", "oga", "ogg", "wav", "webm"}


class MediaError(ValueError):
    """Raised for uploads that cannot be processed (bad format, too large...)."""


@dataclass(frozen=True)
class ProcessedImage:
    base64_data: str
    mime_type: str
    width: int
    height: int
    original_width: int
    original_height: int

    @property
    def data_url(self) -> str:
        return f"data:{self.mime_type};base64,{self.base64_data}"


@dataclass(frozen=True)
class AudioPayload:
    filename: str
    content: bytes
    content_type: str

    def as_openai_file(self) -> tuple[str, bytes, str]:
        """Tuple form accepted by ``client.audio.transcriptions.create(file=...)``."""
        return (self.filename, self.content, self.content_type)


def downscale_image(img: Image.Image, max_edge: int = DEFAULT_MAX_EDGE) -> Image.Image:
    """Shrink so the longest edge is <= max_edge, preserving aspect ratio."""
    w, h = img.size
    longest = max(w, h)
    if longest <= max_edge:
        return img
    scale = max_edge / longest
    new_size = (max(1, round(w * scale)), max(1, round(h * scale)))
    return img.resize(new_size, Image.Resampling.LANCZOS)


def process_image(raw: bytes, max_edge: int = DEFAULT_MAX_EDGE) -> ProcessedImage:
    """Validate, orient, downscale, convert to RGB and base64-encode an image.

    EXIF orientation is applied *before* resizing. Browsers display photos with
    their EXIF rotation applied, so the VLM has to see the same orientation or
    every normalized coordinate it returns will be rotated relative to the UI.
    """
    if not raw:
        raise MediaError("Empty image upload.")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise MediaError("Image exceeds the 20 MB upload limit.")

    try:
        with Image.open(io.BytesIO(raw)) as opened:
            fmt = (opened.format or "").upper()
            if fmt not in ALLOWED_IMAGE_FORMATS:
                raise MediaError(f"Unsupported image format: {fmt or 'unknown'}.")
            transposed = ImageOps.exif_transpose(opened)
            # Detach from the file handle before the `with` block closes it.
            img = transposed if transposed is not None and transposed is not opened else opened.copy()
            img.load()
    except UnidentifiedImageError as exc:
        raise MediaError("File is not a readable image.") from exc

    original_w, original_h = img.size

    if img.mode != "RGB":
        # Flatten transparency onto white instead of letting it turn black.
        if img.mode in ("RGBA", "LA", "P"):
            rgba = img.convert("RGBA")
            background = Image.new("RGB", rgba.size, (255, 255, 255))
            background.paste(rgba, mask=rgba.split()[-1])
            img = background
        else:
            img = img.convert("RGB")

    img = downscale_image(img, max_edge)

    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=88, optimize=True)
    encoded = base64.b64encode(buf.getvalue()).decode("ascii")
    buf.close()

    return ProcessedImage(
        base64_data=encoded,
        mime_type="image/jpeg",
        width=img.width,
        height=img.height,
        original_width=original_w,
        original_height=original_h,
    )


def prepare_audio(raw: bytes, content_type: str | None, filename: str | None = None) -> AudioPayload:
    """Build a Whisper-ready file payload from a browser upload.

    MediaRecorder produces ``audio/webm;codecs=opus`` in Chrome/Firefox and
    ``audio/mp4`` in Safari. We strip codec parameters, pick the matching
    extension and always send a filename, which Whisper needs to detect the
    container.
    """
    if not raw:
        raise MediaError("Empty audio upload.")
    if len(raw) > 25 * 1024 * 1024:
        raise MediaError("Audio exceeds Whisper's 25 MB limit.")

    base_type = (content_type or "").split(";")[0].strip().lower()
    ext = AUDIO_EXTENSIONS.get(base_type)

    if ext is None and filename and "." in filename:
        candidate = filename.rsplit(".", 1)[-1].lower()
        if candidate in WHISPER_EXTENSIONS:
            ext = candidate

    if ext is None:
        # Sniff the container from magic bytes as a last resort.
        if raw[:4] == b"\x1a\x45\xdf\xa3":
            ext = "webm"
        elif raw[:4] == b"RIFF":
            ext = "wav"
        elif raw[:4] == b"OggS":
            ext = "ogg"
        elif raw[4:8] == b"ftyp":
            ext = "m4a"
        elif raw[:3] == b"ID3" or raw[:2] == b"\xff\xfb":
            ext = "mp3"
        else:
            ext = "webm"  # MediaRecorder default

    clean_type = base_type or f"audio/{ext}"
    if ext == "webm":
        clean_type = "audio/webm"
    return AudioPayload(filename=f"audio.{ext}", content=raw, content_type=clean_type)
