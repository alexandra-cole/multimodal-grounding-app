# AI Prompt & Audit Log

**Student:** Alexandra Cole
**Course:** AD331 Artificial Intelligence — Week 8 Hands-On Assignment
**AI coding assistant:** Claude (Anthropic)
**Date:** December 6, 2026

This log records the prompt used to generate the baseline, what the AI produced, the flaws found during the audit (with before/after diffs), and how each item on the assignment's audit checklist was verified.

---

## 1. Initial Prompt

The assignment's sample prompt was used as the core instruction, together with the assignment's project layout, audit checklist and test specifications as context.

```text
You are a Principal Full-Stack AI Systems Architect specializing in multimodal
vision-language interfaces.

Build a production-grade multimodal system in Python 3.11 (FastAPI) and Next.js
(React 19/App Router) featuring visual grounding and real-time Server-Sent
Events (SSE) streaming.

Requirements:
1. Backend (FastAPI):
 - Ingest `multipart/form-data` containing an image file (PNG/JPEG) and an
   optional audio file (WAV/MP3/WEBM) or text query string.
 - If audio is provided, transcribe it using OpenAI Whisper API
   (`client.audio.transcriptions.create`).
 - Image Processor (src/media_processor.py): Use Pillow to resize images
   exceeding 2048x2048 while preserving aspect ratio, convert to RGB, and
   base64-encode for VLM ingestion.
 - Multimodal Engine (src/multimodal_engine.py): Call GPT-4o (or Claude 3.5
   Sonnet) requesting structured visual grounding:
   * Prompt instruction: "Detect objects matching the query. Output markdown
     text explanations, and for each key entity, emit a strict JSON tag:
     <box label='...' ymin='...' xmin='...' ymax='...' xmax='...'
     severity='LOW|MED|HIGH' /> with coordinates normalized from 0 to 1000."
 - Streaming: Stream chunks via `sse-starlette` (EventSource format). Emit two
   event types:
   * `event: text` with raw token deltas for the explanation.
   * `event: box` parsed whenever a `<box ... />` tag is completed, containing
     normalized coordinates.

2. Frontend (Next.js 14/15 / React):
 - MediaUploader: Support image drag-and-drop and browser audio recording
   using the MediaRecorder API.
 - GroundingCanvas: Render the uploaded image responsively. Overlay an HTML5
   `<canvas>` or absolute SVG matching the natural aspect ratio of the image.
 - As `box` events stream in via SSE, draw labeled, color-coded bounding boxes
   on the canvas. Adjust for responsive scaling (mapping [0, 1000] coordinates
   to naturalWidth vs. rendered clientWidth).
 - StreamingConsole: Render streaming text analysis in real time with
   auto-scrolling.

Provide clean, modular, typed code across the designated backend and frontend
files.
```

**Additional context supplied with the prompt:** the Step 1 directory tree, the Step 3 audit checklist, the Step 4 UI requirements (input tray, hover inspection, toggle switch, latency bar) and the Step 5 test specifications.

## 2. What the AI Generated

| Area | Files |
|---|---|
| Backend | `src/main.py`, `src/schemas.py`, `src/media_processor.py`, `src/multimodal_engine.py`, `src/projection.py` |
| Backend tests | `tests/test_media.py`, `tests/test_streaming.py`, `tests/test_projection.py`, `tests/conftest.py` |
| Frontend | `app/page.tsx`, `components/MediaUploader.tsx`, `components/GroundingCanvas.tsx`, `components/StreamingConsole.tsx`, `lib/sse_client.ts`, `lib/projection.ts`, `lib/markdown.tsx` |
| Frontend tests | `tests/e2e_smoke.spec.ts` |
| Ops | `Dockerfile` ×2, `docker-compose.yml`, `render.yaml` |

The draft was mostly sound structurally. The audit below covers what was wrong and what was verified.

---

## 3. Flaws Found and Fixed

### Flaw 1 — SSE frames corrupted when `\r\n` is split across network chunks (streaming buffer)

**File:** `frontend/src/lib/sse_client.ts`

**Problem.** sse-starlette terminates every line with `\r\n`. The draft parser normalized line endings *per chunk* with `replace(/\r\n?/g, "\n")`. When the network delivered `…data: {…}\r` in one chunk and `\n` in the next, the lone `\r` became `\n`, and the following `\n` made a blank line, so the parser saw an early frame boundary. Depending on where the split landed, an `event:` line was separated from its `data:` line and the event was dispatched under the default name and silently ignored, so a bounding box never appeared.

**How it was found.** Writing the parser test to feed the stream in every chunk size from 1 to 9 characters instead of a single fixed size. Fixed-size chunking that never split a CRLF had passed.

```diff
 export class SSEParser {
   private buffer = "";
+  private pendingCR = false;

   push(chunk: string): SSEMessage[] {
-    this.buffer += chunk.replace(/\r\n?/g, "\n");
+    // sse-starlette ends lines with CRLF. A chunk can end between "\r" and
+    // "\n", so hold a trailing "\r" until we see what follows it.
+    let input = (this.pendingCR ? "\r" : "") + chunk;
+    this.pendingCR = input.endsWith("\r");
+    if (this.pendingCR) input = input.slice(0, -1);
+    this.buffer += input.replace(/\r\n?/g, "\n");
```

**Guarded by:** `frontend/tests/e2e_smoke.spec.ts › SSE parser reassembles frames split across chunks` (all chunk sizes 1–9).

---

### Flaw 2 — Upstream model stream leaked when the client disconnects (streaming memory leak)

**File:** `backend/src/multimodal_engine.py`

**Problem.** `stream_vlm()` closes the OpenAI stream and client in a `finally` block, but the draft consumed it with a bare `async for`. When the user clicks **Stop**, closes the tab, or starts a new analysis, the outer SSE generator is cancelled, but the inner async generator is only finalized whenever the garbage collector gets to it. Until then the HTTP connection to the model provider stays open and keeps generating (and billing) tokens. Under repeated cancels this accumulates open sockets.

```diff
         parser = BoxTagParser()
-        async for delta in stream_vlm(intent, image, settings):
-            if telemetry.ttft_ms is None:
-                telemetry.ttft_ms = ms_since(t0)
-            for kind, payload in parser.feed(delta):
-                yield _to_event(kind, payload)
+        # aclosing() guarantees the upstream generator's `finally` runs even
+        # if this generator is cancelled mid-stream.
+        async with aclosing(stream_vlm(intent, image, settings)) as tokens:
+            async for delta in tokens:
+                if telemetry.ttft_ms is None:
+                    telemetry.ttft_ms = ms_since(t0)
+                for kind, payload in parser.feed(delta):
+                    yield _to_event(kind, payload)
```

`main.py` also checks `request.is_disconnected()` between events and stops yielding, and the frontend aborts the `fetch` with an `AbortController` on Stop, on a new run, and on unmount.

---

### Flaw 3 — Recorder auto-stop inside a state updater; waveform canvas not yet mounted (audio capture)

**File:** `frontend/src/components/MediaUploader.tsx`

**Problem.** (a) The 30-second auto-stop called `recorder.stop()` *inside* a `setSeconds` updater function. Updaters must be pure; React Strict Mode runs them twice in development, and the expression-statement form also fails the `@typescript-eslint/no-unused-expressions` lint rule, which fails `next build`. (b) `drawWaveform` looked up the `<canvas>` once, immediately after `setRecording(true)`, but the canvas only exists after that state change re-renders, so the function returned early and the live waveform never drew.

```diff
-      timerRef.current = setInterval(() => {
-        setSeconds((s) => {
-          if (s + 1 >= MAX_RECORDING_SECONDS) recorder.state === "recording" && recorder.stop();
-          return s + 1;
-        });
-      }, 1000);
-      requestAnimationFrame(() => drawWaveform(analyser));
+      timerRef.current = setInterval(() => setSeconds((s) => s + 1), 1000);
+      drawWaveform(analyser);
 ...
+  // Auto-stop at the time limit.
+  useEffect(() => {
+    if (recording && seconds >= MAX_RECORDING_SECONDS) stopRecording();
+  }, [recording, seconds, stopRecording]);
```

```diff
   const drawWaveform = (analyser: AnalyserNode) => {
-    const canvas = waveRef.current;
-    if (!canvas) return;
-    const ctx = canvas.getContext("2d");
-    if (!ctx) return;
     const data = new Uint8Array(analyser.fftSize);
     const render = () => {
+      // Look the canvas up every frame: it mounts on the render after
+      // `recording` flips to true.
+      const canvas = waveRef.current;
+      const ctx = canvas?.getContext("2d");
+      if (canvas && ctx) {
         analyser.getByteTimeDomainData(data);
         ...
+      }
       rafRef.current = requestAnimationFrame(render);
     };
```

Teardown (`cancelAnimationFrame`, `clearInterval`, stopping mic tracks, `AudioContext.close()`) runs on stop and on unmount, so the mic indicator turns off and nothing keeps running in the background.

---

### Flaw 4 — SSE payload built by slicing a JSON string (serialization)

**File:** `backend/src/schemas.py`

**Problem.** The draft produced the SSE `data` field by serializing the whole model and cutting off the wrapper by character position. It happened to work, but it breaks silently if the field name, field order or serializer options change.

```diff
     def to_sse(self) -> dict:
-        return {"event": self.event, "data": self.model_dump_json(include={"data"})[8:-1]}
+        return {"event": self.event, "data": json.dumps(self.data, separators=(",", ":"))}
```

---

## 4. Assignment Audit Checklist — Verification

| Checklist item | Finding | Evidence |
|---|---|---|
| **Aspect ratio & coordinate mismatch** (boxes positioned by container %, not the displayed image) | The canvas uses `object-fit: contain` in a fixed-height stage, so letterboxing always occurs. Boxes are projected onto the *rendered image rect* computed from `naturalWidth/Height` and `clientWidth/Height`, re-measured by a `ResizeObserver`. EXIF orientation is applied on the backend before resizing so the model and the browser agree on orientation. | `lib/projection.ts`, `GroundingCanvas.tsx`; tests `test_projection.py` (incl. letterbox + 4 widths), `e2e_smoke.spec.ts`, `test_exif_orientation_applied_before_resize` |
| **Buffer splitting in chunked SSE parsing** (`<box … ymin="1` / `00" … />`) | Backend `BoxTagParser` buffers until `>` and holds back partial `<box` prefixes; frontend `SSEParser` buffers until a blank line (plus Flaw 1 fix). | `test_tag_split_at_every_position_still_parses` (every split point of a tag), `test_single_character_stream`, SSE parser test |
| **Audio ingestion & WebM decoding** | `prepare_audio` strips `;codecs=opus`, maps MIME → extension (WebM, Safari MP4 → `.m4a`, OGG, WAV, MP3), sniffs magic bytes when the MIME type is missing, and always sends `("audio.webm", bytes, "audio/webm")` to Whisper. The client also names the blob `audio.webm`/`audio.m4a`. | `test_webm_opus_upload_becomes_whisper_ready_payload`, `test_safari_mp4_recording_maps_to_m4a`, `test_transcription_handler_sends_named_webm_file` |
| **Base64 memory overhead** | Raw uploads capped at 20 MB; image downsampled to ≤2048 px longest edge and re-encoded as JPEG q88 *before* base64; the full-resolution bytes are released right after processing; Pillow runs in a worker thread so concurrent requests don't block the event loop. | `media_processor.py`, `main.py`; `test_downsamples_4000x3000_to_2048_longest_edge` |
| **Upload lifetime with streaming responses** (extra check) | FastAPI closes `UploadFile` objects when the handler returns, which happens *before* a streaming body runs. Upload bytes are therefore read inside the handler, never inside the generator. | `main.py` `analyze()` |

## 5. Final Result

* `uv run pytest -v` — all backend tests pass, including the five assignment tests, every-position tag-split tests and coordinate edge cases. Tests run in mock mode and need no API key.
* `npx playwright test` — projection and SSE parser tests pass; the browser smoke test runs with `npm run test:e2e` when both servers are up.
