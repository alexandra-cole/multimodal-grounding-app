/**
 * Coordinate projection: normalized VLM boxes -> on-screen pixels.
 *
 * The VLM returns [ymin, xmin, ymax, xmax] on a 0-1000 scale relative to the
 * full image. The browser draws that image at some arbitrary size, possibly
 * letterboxed by `object-fit: contain`. Boxes must be projected onto the
 * *rendered image pixels*, not onto the container, or they drift whenever the
 * aspect ratio of the container differs from the photo's.
 */

export type Box2D = [ymin: number, xmin: number, ymax: number, xmax: number];

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PixelBox {
  top: number;
  left: number;
  bottom: number;
  right: number;
  width: number;
  height: number;
}

export const NORMALIZED_MAX = 1000;

/** Where the image's pixels actually sit inside an <img> element's box. */
export function renderedImageRect(
  naturalWidth: number,
  naturalHeight: number,
  clientWidth: number,
  clientHeight: number,
  objectFit: "contain" | "fill" = "contain",
): Rect {
  if (naturalWidth <= 0 || naturalHeight <= 0 || clientWidth <= 0 || clientHeight <= 0) {
    return { left: 0, top: 0, width: 0, height: 0 };
  }
  if (objectFit === "fill") {
    return { left: 0, top: 0, width: clientWidth, height: clientHeight };
  }
  const scale = Math.min(clientWidth / naturalWidth, clientHeight / naturalHeight);
  const width = naturalWidth * scale;
  const height = naturalHeight * scale;
  return { left: (clientWidth - width) / 2, top: (clientHeight - height) / 2, width, height };
}

/** Project a normalized [ymin, xmin, ymax, xmax] box onto a rendered rect. */
export function projectBox(box: Box2D, rect: Rect): PixelBox {
  const clamp = (v: number) => Math.max(0, Math.min(NORMALIZED_MAX, v));
  const [ymin, xmin, ymax, xmax] = box.map(clamp) as Box2D;
  const top = rect.top + (ymin / NORMALIZED_MAX) * rect.height;
  const left = rect.left + (xmin / NORMALIZED_MAX) * rect.width;
  const bottom = rect.top + (ymax / NORMALIZED_MAX) * rect.height;
  const right = rect.left + (xmax / NORMALIZED_MAX) * rect.width;
  return { top, left, bottom, right, width: right - left, height: bottom - top };
}

/** Convenience for the assignment's Test 5 format: [top, left, bottom, right]. */
export function projectToArray(box: Box2D, rect: Rect): [number, number, number, number] {
  const p = projectBox(box, rect);
  return [p.top, p.left, p.bottom, p.right];
}
