import io

from PIL import Image


def make_image_bytes(size=(800, 600), mode="RGB", fmt="JPEG", exif_orientation: int | None = None) -> bytes:
    color = (200, 60, 60, 128) if mode == "RGBA" else (200, 60, 60)
    img = Image.new(mode, size, color)
    buf = io.BytesIO()
    kwargs = {}
    if exif_orientation is not None:
        exif = Image.Exif()
        exif[0x0112] = exif_orientation  # Orientation tag
        kwargs["exif"] = exif.tobytes()
    img.save(buf, format=fmt, **kwargs)
    return buf.getvalue()
