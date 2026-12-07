# Video Walkthrough Script — Target 6:00 (allowed 5:00–7:00)

Read the **SAY** lines out loud. The **SCREEN** lines tell you what to show while you say them. Timestamps are cumulative targets; if you are running long, trim the lines marked *(optional)*.

---

## Before you hit record (5-minute checklist)

- [ ] Backend running: `cd backend && uv run uvicorn src.main:app --port 8000` (or `docker compose up`)
- [ ] Frontend running: `cd frontend && pnpm dev` → <http://localhost:3000> (or your Vercel URL)
- [ ] The badge in the top-right of the app says **gpt-4o · Whisper** (not "mock mode"). If you're demoing the deployed version, open the Render `/health` URL first to wake it.
- [ ] A test photo saved to your Desktop: cracked concrete, water-stained ceiling, rusted pipe, or a damaged sidewalk. A real phone photo works best.
- [ ] Do one practice analysis so the microphone permission prompt is already accepted.
- [ ] Open these tabs/windows in order:
  1. GitHub repo page showing **README.md** (scroll to the Mermaid diagram)
  2. VS Code with the project open
  3. **ai_prompt_log.md** in VS Code (Markdown preview is easiest to read)
  4. The app in the browser (not maximized, so you can resize it later)
  5. A terminal in `backend/` ready to run `uv run pytest -v`
- [ ] Recorder (Loom / OBS / Zoom) set to **screen + webcam bubble**, webcam visible the whole time.
- [ ] Close notifications; zoom the browser and editor to ~125% so text is readable.

---

## Section 1 — Architecture & Stack Overview (0:00 → 1:00)

**SCREEN:** GitHub README, top of the page.

**SAY:**
> Hi, I'm Alexandra Cole, and this is my Week 8 project: a multimodal field inspection assistant. An inspector uploads a photo of damaged infrastructure, asks a question out loud, and the app streams back an analysis while drawing labeled bounding boxes on the image in real time.

**SCREEN:** Scroll to the Mermaid sequence diagram.

**SAY:**
> The system is split into two parts. The Next.js frontend, written in React and TypeScript with Tailwind, owns everything the user sees: image upload, microphone recording, and drawing the boxes. The FastAPI backend in Python owns the heavy lifting: it resizes the image with Pillow, sends the audio to Whisper for transcription, and calls GPT-4o for visual grounding. The API key never touches the browser.

> The browser sends one multipart request with the image and the audio. The backend answers with a Server-Sent Events stream. There are a few event types: `meta` carries the transcription, `text` carries each chunk of the explanation, `box` is sent the moment a complete bounding box is parsed, and `telemetry` reports the latency at the end.

**SCREEN:** Scroll to the project layout tree (or show the folders in VS Code).

**SAY:**
> On the backend, `media_processor` handles images and audio, and `multimodal_engine` builds the prompt and turns the model's token stream into events. On the frontend there are three main components: the MediaUploader, the GroundingCanvas, and the StreamingConsole.

---

## Section 2 — AI Code Generation & Audit Review (1:00 → 2:30)

**SCREEN:** `ai_prompt_log.md`, Section 1 (the prompt).

**SAY:**
> I generated the baseline with an AI coding assistant, Claude, using the assignment's architect prompt. It asks for a FastAPI backend that streams `text` and `box` events, and a Next.js canvas that maps zero-to-one-thousand coordinates onto the image. Then I audited the output. Here are two concrete flaws I found.

**SCREEN:** Scroll to **Flaw 1** and its diff.

**SAY:**
> Flaw one is in the frontend's streaming parser. sse-starlette ends every line with a carriage return plus a newline. The AI's parser cleaned up those line endings one network chunk at a time. If a chunk ended right between the carriage return and the newline, the parser saw an extra blank line, split the event in half, and the bounding box was silently dropped. My tests only caught it once I fed the stream in every chunk size from one to nine characters. The fix holds a trailing carriage return until the next chunk arrives.

**SCREEN:** Scroll to **Flaw 2** and its diff.

**SAY:**
> Flaw two is a memory leak on the backend. The code that streams from GPT-4o closes its connection in a `finally` block, but the AI consumed it with a plain `async for`. So when the user clicks Stop or closes the tab, the connection to OpenAI could stay open and keep generating tokens. I wrapped it in `aclosing`, so the upstream stream is closed right away on cancel.

**SCREEN:** Scroll to Section 4, the checklist table. *(optional)*

**SAY:** *(optional)*
> I also checked every item on the audit checklist: letterbox drift, tags split across chunks, WebM filenames for Whisper, and base64 memory. Each one has a test.

---

## Section 3 — Live Demo: Image Upload + Audio Ingestion (2:30 → 4:00)

**SCREEN:** Switch to the app in the browser.

**SAY:**
> Here's the app running. The badge up here confirms the backend is connected to GPT-4o and Whisper.

**SCREEN:** Drag your photo onto the dropzone.

**SAY:**
> I'll drag in a photo. The thumbnail preview appears immediately on the client side, and the full image shows up in the grounding canvas.

**SCREEN:** Click the microphone button. Speak your query clearly, then click stop.

**SAY (this is your recorded voice query):**
> "Highlight any cracks or water damage in this image, and rate the severity of each one."

**SCREEN:** Point at the waveform/timer while recording, then the playback control after you stop.

**SAY:**
> While I was talking you could see the live waveform and the recording timer. The browser records WebM with the Opus codec, and the backend makes sure Whisper receives it with the right filename and MIME type, because Whisper rejects WebM bytes that are labeled as a WAV file.

**SCREEN:** Click **Analyze**. Point at the top of the right-hand console when the "Heard" line appears.

**SAY:**
> When I hit Analyze, the first thing that comes back is the transcription of my voice query, shown right here.

---

## Section 4 — Streaming Grounding & Dynamic Canvas Rendering (4:00 → 5:30)

**SCREEN:** Let the stream run. Point at the console text and the boxes as they appear.

**SAY:**
> Now you can see the analysis streaming in token by token, and each time the model finishes a box tag, a labeled box snaps onto the image. They're color-coded by severity: red for high, amber for medium, green for low. Behind the scenes the backend keeps a buffer, so even when a tag is split across two tokens it's only parsed once it's complete, and the raw tags never show up in the text.

**SCREEN:** Hover over a box on the image, then over an item in the findings list.

**SAY:**
> Hovering over a box shows its label, severity, the normalized coordinates the model returned, and the pixel position it maps to. The findings list is linked too: hovering here highlights the same box on the image.

**SCREEN:** Click the **Boxes** toggle off, then on.

**SAY:**
> This switch hides and shows the overlay.

**SCREEN:** Point at the latency bar at the bottom of the console.

**SAY:**
> The latency bar shows transcription time, time to first token, and total processing time.

**SCREEN:** Grab the browser window edge and drag it narrower and wider a few times. Point at the gray metrics line under the canvas.

**SAY:**
> Now the important part: resizing. As I make the window smaller and larger, the boxes stay locked onto the same features with no drift. That's because the image uses object-fit contain, so it's letterboxed, and the overlay is projected onto the actual rendered image area, which is computed from the natural width and height versus the client width and height. A ResizeObserver recalculates it on every layout change. You can see the rendered size and offset updating live in this line under the canvas.

---

## Section 5 — QA Test Suite (5:30 → 6:15)

**SCREEN:** Switch to the terminal in `backend/`. Run:

```bash
uv run pytest -v
```

**SAY (while it runs):**
> Finally, the automated test suite. These tests run in mock mode, so they don't need an API key. They cover the five required areas: downsampling a 4000 by 3000 image to 2048 pixels with EXIF orientation, preparing WebM audio for Whisper, the SSE endpoint returning `text` and `box` events through an httpx AsyncClient, coordinates staying within zero to one thousand, and projecting a box into a 500-by-500 container.

**SCREEN:** Scroll to the green summary line.

**SAY:**
> Plus every possible split position of a box tag across two chunks. Everything passes.

**SCREEN:** Back to the app (or the README).

**SAY:**
> That's my multimodal grounding assistant: voice and image in, streaming analysis and live bounding boxes out. Thanks for watching.

---

## Timing tips

* Speaking at a normal pace this script is about **5:45–6:30** including the demo pauses. Check your recorder's clock at the end of Section 2: if you're past **2:45**, skip the optional checklist lines.
* If the model takes a few seconds before the first token, fill the gap with: *"Time to first token includes the Whisper transcription, so the wait here is mostly speech-to-text."*
* If a box lands slightly off a feature, that is the model's prediction, not the rendering. You can say: *"The placement comes from GPT-4o's prediction. What matters for the rendering is that it stays in the same spot when I resize."*
* If something fails live, keep going: the error message appears in the console. Click Analyze again; the app aborts the previous stream cleanly.
