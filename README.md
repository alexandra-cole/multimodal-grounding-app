# Multimodal Grounding App — Field Inspection Assistant

A full-stack multimodal application: an inspector uploads a photo of damaged infrastructure (or a designer uploads a UI screenshot), asks a question **by voice**, and watches the analysis **stream in token by token** while **labeled, severity-coded bounding boxes snap onto the image** in real time.

| Layer | Stack |
|---|---|
| Frontend | Next.js 15 (App Router) · React 19 · TypeScript · Tailwind CSS v4 · Lucide icons |
| Backend | Python 3.11 · FastAPI · Pillow · OpenAI SDK · sse-starlette |
| Models | **GPT-4o** (visual grounding, configurable) · **Whisper** (speech-to-text) |
| Transport | `multipart/form-data` in → **Server-Sent Events** (`text/event-stream`) out |
| Tests | pytest + pytest-asyncio + httpx (backend) · Playwright (frontend) |
| Deploy | Docker Compose (local) · Render (backend) + Vercel (frontend) |

---

## 1. System Architecture

```mermaid
sequenceDiagram
    autonumber
    actor U as Inspector
    participant C as Next.js Client<br/>(MediaUploader)
    participant API as FastAPI<br/>/api/analyze
    participant MP as media_processor<br/>(Pillow)
    participant W as Whisper ASR
    participant V as VLM Grounding Engine<br/>(GPT-4o)
    participant P as BoxTagParser
    participant G as React GroundingCanvas<br/>+ StreamingConsole

    U->>C: Drop image + record voice query
    C->>API: POST multipart/form-data (image, audio.webm, query)
    API->>MP: asyncio.to_thread(process_image)
    MP-->>API: EXIF-oriented, ≤2048px, RGB JPEG (base64)
    API-->>C: 200 text/event-stream (stream opens)
    API->>W: transcriptions.create(file=("audio.webm", bytes, "audio/webm"))
    W-->>API: "Highlight the cracked beam…"
    API-->>C: event: meta {transcription}
    API->>V: chat.completions.create(stream=True, image + intent)
    loop every token delta
        V-->>P: "…beam <box label='Cra" / "cked beam' ymin='120' …/>"
        P-->>API: text segments + completed boxes
        API-->>C: event: text {delta}
        API-->>C: event: box {label, box_2d, severity}
        C->>G: append text · project box onto rendered image
    end
    API-->>C: event: telemetry {transcription_ms, ttft_ms, total_ms}
    API-->>C: event: done
```

**Separation of concerns**

* The **Next.js client** owns all UI state: media capture (drag-and-drop, clipboard paste, `MediaRecorder` with live waveform), the SSE reader, coordinate projection and rendering. It never talks to OpenAI directly, so no API key reaches the browser.
* The **FastAPI server** owns pre-processing, model orchestration and streaming. CPU-bound Pillow work runs in `asyncio.to_thread`, and all network calls use `AsyncOpenAI`, so **no blocking I/O runs on the event loop**.

**SSE protocol** (`POST /api/analyze`)

| Event | Payload | When |
|---|---|---|
| `meta` | `{transcription, transcription_ms}` | after Whisper (only if audio was sent) |
| `meta` | `{intent, model, mock, image:{width,height,original_width,original_height}, preprocess_ms}` | before the VLM call |
| `text` | `{delta}` | every text fragment (box tags removed) |
| `box` | `{id, label, ymin, xmin, ymax, xmax, severity, box_2d}` | each time a `<box … />` tag is completed |
| `telemetry` | `{transcription_ms, ttft_ms, total_ms, image_width, image_height, model, mock}` | end of stream |
| `error` | `{message}` | provider/auth failures (the stream stays well-formed) |
| `done` | `{ok: true}` | last event |

`EventSource` only supports GET, so the client uses `fetch()` + `ReadableStream` + `TextDecoderStream` and a buffered SSE parser (`frontend/src/lib/sse_client.ts`).

### Project layout

```
multimodal-grounding-app/
├── README.md · ai_prompt_log.md · VIDEO_SCRIPT.md · SUBMISSION.md
├── docker-compose.yml · render.yaml · .gitignore
├── backend/
│   ├── pyproject.toml · .env.example · Dockerfile
│   ├── src/
│   │   ├── main.py              # FastAPI app, CORS, /health, /api/analyze (SSE)
│   │   ├── schemas.py           # GroundedBox, StreamEvent, Telemetry (Pydantic)
│   │   ├── media_processor.py   # Pillow EXIF/resize/RGB/base64 + Whisper file prep
│   │   ├── multimodal_engine.py # prompt, Whisper, VLM stream, BoxTagParser, SSE generator
│   │   └── projection.py        # Python mirror of the frontend projection math
│   └── tests/
│       ├── test_media.py        # Tests 1-2: downsampling/EXIF, WebM payload
│       ├── test_streaming.py    # Tests 3-4: SSE formatting, chunk splits, coordinate bounds
│       └── test_projection.py   # Test 5: responsive coordinate projection
└── frontend/
    ├── package.json · Dockerfile · playwright.config.ts
    ├── src/app/{layout.tsx,page.tsx,globals.css}
    ├── src/components/
    │   ├── MediaUploader.tsx    # dropzone, thumbnail, mic recorder + waveform, text prompt
    │   ├── GroundingCanvas.tsx  # image + SVG overlay, hover inspection, visibility toggle
    │   └── StreamingConsole.tsx # markdown stream, transcription, findings, latency bar
    ├── src/lib/{sse_client.ts,projection.ts,markdown.tsx,types.ts,utils.ts}
    └── tests/e2e_smoke.spec.ts  # projection + SSE parser + browser smoke test
```

---

## 2. Installation & Setup

**Prerequisites:** Python 3.11+, [uv](https://docs.astral.sh/uv/), Node.js 20+, pnpm (or npm), an OpenAI API key.

### Backend (uv)

```bash
cd backend
cp .env.example .env          # then paste your OPENAI_API_KEY into .env
uv sync                       # creates .venv and installs app + dev dependencies
uv run uvicorn src.main:app --reload --port 8000
```

Check it: <http://localhost:8000/health> → `{"status":"ok","model":"gpt-4o","mock":false}`.
Interactive API docs: <http://localhost:8000/docs>.

> No key yet? Leave `OPENAI_API_KEY` empty and the backend runs in **mock mode**: a canned stream with three demo boxes, so the whole UI can be tested offline.

### Frontend (pnpm or npm)

```bash
cd frontend
cp .env.example .env.local    # NEXT_PUBLIC_API_URL=http://localhost:8000
pnpm install                  # or: npm install
pnpm dev                      # or: npm run dev
```

Open <http://localhost:3000>. The badge in the top-right shows which model the backend is using.

### Option B — Docker Compose (both services)

```bash
cp backend/.env.example backend/.env   # add your key
docker compose up --build
# frontend → http://localhost:3000   backend → http://localhost:8000
docker compose exec backend uv run pytest -v
```

### Option A — Cloud deployment (Render + Vercel)

1. **Backend → Render.** New → Blueprint → select this repo (`render.yaml`). In the service's Environment tab set `OPENAI_API_KEY` and `CORS_ORIGINS=https://<your-app>.vercel.app`. Wait for `/health` to return `ok`.
2. **Frontend → Vercel.** New Project → import this repo → **Root Directory: `frontend`** → add env var `NEXT_PUBLIC_API_URL=https://<your-backend>.onrender.com` → Deploy.
3. Open the Vercel URL. Microphone access works because Vercel serves HTTPS.

> Render's free tier sleeps after ~15 minutes idle. Open `/health` a minute before demoing.

---

## 3. Visual Grounding Specification

**Coordinate contract.** The VLM is instructed (see `SYSTEM_PROMPT` in `multimodal_engine.py`) to emit one tag per finding:

```html
<box label='Cracked support beam' ymin='120' xmin='45' ymax='380' xmax='410' severity='HIGH' />
```

`[ymin, xmin, ymax, xmax]` are integers on a **0–1000 normalized scale** relative to the full image (y from the top, x from the left). Normalized coordinates do not depend on resolution, so the same numbers are valid for the 2048 px copy the model saw, the 4032 px original, and the 600 px rendering on a phone.

**1. Parsing and buffering (backend).** Token boundaries are arbitrary: one delta can end with `<box label='crack' ymin='1` and the next start with `00' … />`. `BoxTagParser` keeps an accumulating buffer and

* releases text only when it can no longer be the start of a tag (a trailing `<`, `<b`, `<bo` is held back);
* holds everything from `<box` until the closing `>` arrives, then parses attributes with a regex over the **complete** tag;
* validates each box through the `GroundedBox` Pydantic model: coordinates are rounded and **clamped to [0, 1000]**, swapped corners are re-ordered, severity is normalized to `LOW|MED|HIGH`, zero-area and malformed tags are dropped;
* strips tags from the text stream, so the console shows clean Markdown and the canvas gets structured `box` events.

**2. Orientation consistency.** Browsers display JPEGs with their EXIF rotation applied. `process_image` calls `ImageOps.exif_transpose` **before** resizing, so the model sees exactly the orientation the user sees. Without this, phone photos come back with rotated boxes.

**3. Re-projection to client pixels (frontend).** The image is shown with `object-fit: contain` inside a fixed-height stage, so it is **letterboxed**: the drawable area is smaller than the element and offset from its corner. `renderedImageRect()` computes it from `naturalWidth/naturalHeight` and `clientWidth/clientHeight`:

```
scale  = min(clientWidth / naturalWidth, clientHeight / naturalHeight)
width  = naturalWidth  * scale            left = (clientWidth  - width)  / 2
height = naturalHeight * scale            top  = (clientHeight - height) / 2

px_top    = top  + ymin / 1000 * height   px_left  = left + xmin / 1000 * width
px_bottom = top  + ymax / 1000 * height   px_right = left + xmax / 1000 * width
```

A `ResizeObserver` on the `<img>` recomputes this on every layout change, and the SVG overlay is sized to the element, so boxes stay locked to the same pixels at any window size. The footer under the canvas shows the live `natural` vs `rendered` dimensions and letterbox offset, which is handy when demonstrating resizing.

---

## 4. Environment Variables

**Backend** (`backend/.env`)

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `OPENAI_API_KEY` | Yes (for real runs) | — | Whisper transcription and GPT-4o grounding. Empty → mock mode. |
| `PORT` | No | `8000` | Port uvicorn listens on (Render sets this automatically). |
| `CORS_ORIGINS` | No | `http://localhost:3000` | Comma-separated allowed frontend origins. Add your Vercel URL in production. |
| `CORS_ORIGIN_REGEX` | No | — | Optional regex origin, e.g. `https://.*\.vercel\.app` for preview deploys. |
| `VLM_PROVIDER` | No | `openai` | `openai` or `gemini` (Gemini's OpenAI-compatible endpoint). |
| `VLM_MODEL` | No | `gpt-4o` | Vision-language model name (`gemini-2.5-flash` when provider is gemini). |
| `GEMINI_API_KEY` | Only for `gemini` | — | Key for the Gemini provider. Whisper still uses `OPENAI_API_KEY`. |
| `WHISPER_MODEL` | No | `whisper-1` | Speech-to-text model. |
| `MAX_IMAGE_EDGE` | No | `2048` | Longest edge (px) after downsampling. |
| `MOCK_MODE` | No | `0` | `1` forces the canned demo stream (no API calls). |

**Frontend** (`frontend/.env.local`, or Vercel project settings)

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `NEXT_PUBLIC_API_URL` | Yes in production | `http://localhost:8000` | Base URL of the FastAPI backend, inlined at build time. |

**Ports:** backend `8000`, frontend `3000`.

---

## 5. Execution Commands

```bash
# Backend server
cd backend && uv run uvicorn src.main:app --reload --port 8000

# Frontend server
cd frontend && pnpm dev            # or npm run dev

# Backend test suite (all 5 assignment tests + parser/edge cases; no API key needed)
cd backend && uv run pytest -v

# Frontend tests: projection math + SSE parser (no browser needed)
cd frontend && npx playwright test

# Frontend browser smoke test (with both servers running)
cd frontend && npx playwright install chromium && npm run test:e2e

# Everything in containers
docker compose up --build
```

| Assignment test | Where |
|---|---|
| Test 1 — Image downsampling & EXIF orientation | `backend/tests/test_media.py::test_downsamples_4000x3000_to_2048_longest_edge`, `::test_exif_orientation_applied_before_resize` |
| Test 2 — WebM audio format validation | `backend/tests/test_media.py::test_webm_opus_upload_becomes_whisper_ready_payload`, `::test_transcription_handler_sends_named_webm_file` |
| Test 3 — SSE event formatting (httpx.AsyncClient) | `backend/tests/test_streaming.py::test_analyze_endpoint_streams_text_and_box_events` |
| Test 4 — Coordinate normalization | `backend/tests/test_streaming.py::test_streamed_boxes_are_within_0_1000`, `::test_out_of_range_coordinates_are_clamped` |
| Test 5 — Responsive coordinate projection | `backend/tests/test_projection.py::test_square_image_in_500x500_container` and `frontend/tests/e2e_smoke.spec.ts` |

---

## 6. AI Audit Log Summary

The baseline was generated with an AI coding assistant (Claude) from the assignment's sample prompt; the full prompt, findings and diffs are in [`ai_prompt_log.md`](./ai_prompt_log.md).

| # | Flaw found in the AI draft | Category | Fix |
|---|---|---|---|
| 1 | SSE client normalized `\r\n` per chunk, so a CRLF split across two network chunks became `\n\n` and cut a frame in half (sse-starlette uses CRLF) | Streaming buffer | Hold a trailing `\r` until the next chunk; test runs every chunk size 1–9 |
| 2 | Upstream VLM generator was not closed when the browser disconnected, leaking the OpenAI HTTP stream | Streaming memory leak | `contextlib.aclosing()` around the token stream; `finally` closes stream + client |
| 3 | Recorder auto-stop ran a side effect inside a React state updater, and the waveform tried to draw before its `<canvas>` mounted | Audio capture | Auto-stop moved to an effect; render loop looks the canvas up each frame |
| 4 | `StreamEvent.to_sse()` built JSON by slicing a serialized string (`[8:-1]`) | Serialization | Serialize the payload directly with `json.dumps` |

The design-level checklist from the assignment (aspect-ratio/letterbox drift, chunk-split tags, WebM filename for Whisper, base64 memory overhead) was verified against the final code and is covered by tests; see the log for details.
