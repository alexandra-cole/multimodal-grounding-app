"""Media processing tests: image downsampling / EXIF / RGB and WebM audio prep."""

import base64
import io
import sys
import types

import pytest
from PIL import Image

from src.media_processor import MediaError, prepare_audio, process_image
from src.multimodal_engine import EngineSettings, transcribe_audio

from .helpers import make_image_bytes

WEBM_MAGIC = b"\x1a\x45\xdf\xa3"


def decode(processed) -> Image.Image:
    return Image.open(io.BytesIO(base64.b64decode(processed.base64_data)))


# --- Test 1: Image Downsampling & EXIF Orientation --------------------------


def test_downsamples_4000x3000_to_2048_longest_edge():
    out = process_image(make_image_bytes((4000, 3000)))
    assert (out.width, out.height) == (2048, 1536)
    assert (out.original_width, out.original_height) == (4000, 3000)
    img = decode(out)
    assert img.size == (2048, 1536)
    assert img.mode == "RGB"
    assert out.mime_type == "image/jpeg"


def test_exif_orientation_applied_before_resize():
    # Orientation 6 = camera held sideways: stored 4000x3000, displayed 3000x4000.
    out = process_image(make_image_bytes((4000, 3000), exif_orientation=6))
    assert (out.width, out.height) == (1536, 2048)
    assert decode(out).mode == "RGB"


def test_rgba_png_is_flattened_to_rgb():
    out = process_image(make_image_bytes((640, 480), mode="RGBA", fmt="PNG"))
    assert decode(out).mode == "RGB"
    assert (out.width, out.height) == (640, 480)  # small images are not upscaled


def test_rejects_non_image_bytes():
    with pytest.raises(MediaError):
        process_image(b"definitely not an image")


# --- Test 2: WebM Audio Format Validation -----------------------------------


def test_webm_opus_upload_becomes_whisper_ready_payload():
    fake_webm = WEBM_MAGIC + b"\x00" * 2048
    payload = prepare_audio(fake_webm, "audio/webm;codecs=opus", "blob")
    assert payload.filename == "audio.webm"
    assert payload.content_type == "audio/webm"
    name, content, ctype = payload.as_openai_file()
    assert (name, ctype) == ("audio.webm", "audio/webm")
    assert content == fake_webm


def test_missing_content_type_is_sniffed_from_magic_bytes():
    payload = prepare_audio(WEBM_MAGIC + b"\x00" * 64, None, None)
    assert payload.filename == "audio.webm"


def test_safari_mp4_recording_maps_to_m4a():
    payload = prepare_audio(b"\x00\x00\x00\x20ftypM4A " + b"\x00" * 64, "audio/mp4", "recording")
    assert payload.filename == "audio.m4a"


def test_empty_audio_rejected():
    with pytest.raises(MediaError):
        prepare_audio(b"", "audio/webm", "audio.webm")


async def test_transcription_handler_sends_named_webm_file(monkeypatch):
    """The Whisper call must receive a (filename, bytes, mime) tuple ending in .webm."""
    captured = {}

    class FakeTranscriptions:
        async def create(self, model, file):
            captured["model"] = model
            captured["file"] = file
            return types.SimpleNamespace(text=" highlight the crack ")

    class FakeClient:
        def __init__(self, **kwargs):
            self.audio = types.SimpleNamespace(transcriptions=FakeTranscriptions())

        async def close(self):
            captured["closed"] = True

    monkeypatch.setitem(sys.modules, "openai", types.SimpleNamespace(AsyncOpenAI=FakeClient))
    settings = EngineSettings(
        provider="openai",
        vlm_model="gpt-4o",
        whisper_model="whisper-1",
        openai_api_key="sk-test",
        vlm_api_key="sk-test",
        vlm_base_url=None,
        mock=False,
    )
    payload = prepare_audio(WEBM_MAGIC + b"\x00" * 128, "audio/webm;codecs=opus", "blob")
    text = await transcribe_audio(payload, settings)

    assert text == "highlight the crack"
    assert captured["model"] == "whisper-1"
    assert captured["file"][0] == "audio.webm"
    assert captured["file"][2] == "audio/webm"
    assert captured["closed"] is True
