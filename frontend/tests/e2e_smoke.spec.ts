import { expect, test } from "@playwright/test";

import { projectBox, projectToArray, renderedImageRect } from "../src/lib/projection";
import { SSEParser } from "../src/lib/sse_client";

/* ------------------------------------------------------------------------ */
/* Test 5: Responsive Coordinate Projection (pure math, no browser needed)  */
/* ------------------------------------------------------------------------ */

test("projects [100,200,500,600] on a 1000x1000 image into a 500x500 container", () => {
  const rect = renderedImageRect(1000, 1000, 500, 500);
  expect(rect).toEqual({ left: 0, top: 0, width: 500, height: 500 });
  expect(projectToArray([100, 200, 500, 600], rect)).toEqual([50, 100, 250, 300]);
});

test("accounts for object-fit: contain letterboxing", () => {
  // 2000x1000 photo in an 800x800 element -> drawn 800x400, offset 200px down
  const rect = renderedImageRect(2000, 1000, 800, 800);
  expect(rect).toEqual({ left: 0, top: 200, width: 800, height: 400 });
  const px = projectBox([0, 0, 1000, 1000], rect);
  expect([px.top, px.bottom]).toEqual([200, 600]);
});

test("boxes keep their relative position at every window width (no drift)", () => {
  for (const w of [320, 768, 1280, 1920]) {
    const rect = renderedImageRect(4032, 3024, w, (w * 3024) / 4032);
    const px = projectBox([250, 250, 750, 750], rect);
    expect(px.left / rect.width).toBeCloseTo(0.25, 6);
    expect(px.width / rect.width).toBeCloseTo(0.5, 6);
  }
});

/* ------------------------------------------------------------------------ */
/* SSE client parser: frames split across network chunks                     */
/* ------------------------------------------------------------------------ */

test("SSE parser reassembles frames split across chunks", () => {
  const raw =
    'event: text\r\ndata: {"delta":"Crack "}\r\n\r\n' +
    'event: box\r\ndata: {"id":1,"label":"beam","box_2d":[120,45,380,410]}\r\n\r\n' +
    ": ping\r\n\r\n";
  // Every chunk size from 1 to 9 chars, so "\r" and "\n" land in separate chunks.
  for (let size = 1; size <= 9; size++) {
    const parser = new SSEParser();
    const events = [];
    for (let i = 0; i < raw.length; i += size) events.push(...parser.push(raw.slice(i, i + size)));
    events.push(...parser.end());
    expect(events.map((e) => e.event)).toEqual(["text", "box"]);
    expect(JSON.parse(events[1].data).box_2d).toEqual([120, 45, 380, 410]);
  }
});

/* ------------------------------------------------------------------------ */
/* Browser smoke test (runs with `npm run test:e2e` while the app is up)     */
/* ------------------------------------------------------------------------ */

test("UI: upload -> stream -> boxes appear on the canvas", async ({ page }) => {
  test.skip(!process.env.E2E_BASE_URL, "Set E2E_BASE_URL (npm run test:e2e) with frontend + backend running");

  await page.goto("/");
  await expect(page.getByText("Multimodal Input Tray")).toBeVisible();

  // 1x1 PNG is enough to exercise the full pipeline in mock mode.
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  await page.getByTestId("file-input").setInputFiles({ name: "test.png", mimeType: "image/png", buffer: png });
  await page.getByTestId("query-input").fill("find damage");
  await page.getByTestId("analyze-button").click();

  await expect(page.getByTestId("grounded-box").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("Complete")).toBeVisible({ timeout: 60_000 });
});
