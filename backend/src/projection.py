"""Python mirror of frontend/src/lib/projection.ts.

Kept in the backend so the coordinate-projection math is covered by the same
`pytest -v` run as everything else (assignment Test 5, "Backend Mock E2E").
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Rect:
    left: float
    top: float
    width: float
    height: float


def rendered_image_rect(
    natural_w: float, natural_h: float, client_w: float, client_h: float, object_fit: str = "contain"
) -> Rect:
    """Where the image pixels actually sit inside an <img> element's box.

    With object-fit: contain the picture is letterboxed, so the drawable area
    is smaller than clientWidth x clientHeight and offset from the corner.
    """
    if natural_w <= 0 or natural_h <= 0 or client_w <= 0 or client_h <= 0:
        return Rect(0, 0, 0, 0)
    if object_fit == "fill":
        return Rect(0, 0, client_w, client_h)
    scale = min(client_w / natural_w, client_h / natural_h)
    w, h = natural_w * scale, natural_h * scale
    return Rect((client_w - w) / 2, (client_h - h) / 2, w, h)


def project_box(box_2d: list[float], rect: Rect) -> list[float]:
    """[ymin, xmin, ymax, xmax] on 0-1000 -> pixel [top, left, bottom, right]."""
    ymin, xmin, ymax, xmax = box_2d
    return [
        rect.top + ymin / 1000 * rect.height,
        rect.left + xmin / 1000 * rect.width,
        rect.top + ymax / 1000 * rect.height,
        rect.left + xmax / 1000 * rect.width,
    ]
