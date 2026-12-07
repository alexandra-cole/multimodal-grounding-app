"""Test 5: Responsive coordinate projection (Python mirror of projection.ts)."""

import pytest

from src.projection import Rect, project_box, rendered_image_rect


def test_square_image_in_500x500_container():
    rect = rendered_image_rect(1000, 1000, 500, 500)
    assert rect == Rect(0, 0, 500, 500)
    # [ymin, xmin, ymax, xmax] = [100, 200, 500, 600] -> [50, 100, 250, 300]
    assert project_box([100, 200, 500, 600], rect) == [50, 100, 250, 300]


def test_letterboxed_wide_image_offsets_vertically():
    # 2000x1000 photo in an 800x800 box with object-fit: contain
    rect = rendered_image_rect(2000, 1000, 800, 800)
    assert rect == Rect(left=0, top=200, width=800, height=400)
    top, left, bottom, right = project_box([0, 0, 1000, 1000], rect)
    assert (top, left, bottom, right) == (200, 0, 600, 800)


def test_tall_image_offsets_horizontally():
    rect = rendered_image_rect(600, 1200, 1000, 500)
    assert rect.left == pytest.approx(375)
    assert rect.width == pytest.approx(250)


@pytest.mark.parametrize("client_w", [320, 640, 1280, 1920])
def test_projection_scales_without_drift(client_w):
    """Resizing changes pixels, not the box's relative position."""
    rect = rendered_image_rect(4032, 3024, client_w, client_w * 3024 / 4032)
    top, left, bottom, right = project_box([250, 250, 750, 750], rect)
    assert left / rect.width == pytest.approx(0.25)
    assert (right - left) / rect.width == pytest.approx(0.5)
    assert (bottom - top) / rect.height == pytest.approx(0.5)
