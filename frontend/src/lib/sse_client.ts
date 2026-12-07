/**
 * POST multipart/form-data and consume the text/event-stream response.
 *
 * The browser's EventSource API only supports GET, so we read the fetch body
 * as a stream and parse SSE frames ourselves. Network chunks do not respect
 * frame boundaries, so the parser keeps a buffer and only emits complete
 * frames (terminated by a blank line).
 */

import type { GroundedBox, MetaEvent, Telemetry } from "./types";

export interface SSEMessage {
  event: string;
  data: string;
}

export class SSEParser {
  private buffer = "";
  private pendingCR = false;

  /** Add a decoded text chunk; returns every frame completed by it. */
  push(chunk: string): SSEMessage[] {
    // sse-starlette ends lines with CRLF. A chunk can end between "\r" and
    // "\n", so hold a trailing "\r" until we see what follows it.
    let input = (this.pendingCR ? "\r" : "") + chunk;
    this.pendingCR = input.endsWith("\r");
    if (this.pendingCR) input = input.slice(0, -1);
    this.buffer += input.replace(/\r\n?/g, "\n");
    const messages: SSEMessage[] = [];
    let boundary = this.buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const frame = this.buffer.slice(0, boundary);
      this.buffer = this.buffer.slice(boundary + 2);
      const msg = parseFrame(frame);
      if (msg) messages.push(msg);
      boundary = this.buffer.indexOf("\n\n");
    }
    return messages;
  }

  /** Flush a final frame that was not followed by a blank line. */
  end(): SSEMessage[] {
    const rest = this.buffer + (this.pendingCR ? "\n" : "");
    this.pendingCR = false;
    this.buffer = "";
    const msg = rest.trim() ? parseFrame(rest) : null;
    return msg ? [msg] : [];
  }
}

function parseFrame(frame: string): SSEMessage | null {
  let event = "message";
  const data: string[] = [];
  for (const line of frame.split("\n")) {
    if (!line || line.startsWith(":")) continue; // comments = keep-alive pings
    const idx = line.indexOf(":");
    const field = idx === -1 ? line : line.slice(0, idx);
    let value = idx === -1 ? "" : line.slice(idx + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  return data.length ? { event, data: data.join("\n") } : null;
}

export interface AnalyzeRequest {
  apiUrl: string;
  image: File;
  audio?: Blob | null;
  query?: string;
  signal?: AbortSignal;
}

export interface StreamHandlers {
  onMeta?: (meta: MetaEvent) => void;
  onText?: (delta: string) => void;
  onBox?: (box: GroundedBox) => void;
  onTelemetry?: (t: Telemetry) => void;
  onError?: (message: string) => void;
  onDone?: () => void;
}

export function audioFilename(mime: string): string {
  const base = mime.split(";")[0].trim().toLowerCase();
  if (base.includes("mp4") || base.includes("m4a") || base.includes("aac")) return "audio.m4a";
  if (base.includes("ogg")) return "audio.ogg";
  if (base.includes("wav")) return "audio.wav";
  if (base.includes("mpeg") || base.includes("mp3")) return "audio.mp3";
  return "audio.webm";
}

export async function streamAnalyze(req: AnalyzeRequest, handlers: StreamHandlers): Promise<void> {
  const form = new FormData();
  form.append("image", req.image, req.image.name || "image.jpg");
  if (req.audio && req.audio.size > 0) {
    form.append("audio", req.audio, audioFilename(req.audio.type || "audio/webm"));
  }
  if (req.query?.trim()) form.append("query", req.query.trim());

  const res = await fetch(`${req.apiUrl.replace(/\/$/, "")}/api/analyze`, {
    method: "POST",
    body: form,
    signal: req.signal,
    headers: { Accept: "text/event-stream" },
  });

  if (!res.ok || !res.body) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (body?.detail) detail = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
    } catch {
      /* not JSON */
    }
    throw new Error(`Backend rejected the request: ${detail}`);
  }

  // TextDecoderStream keeps multi-byte UTF-8 characters intact across chunks.
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  const parser = new SSEParser();
  let finished = false;

  const dispatch = (msg: SSEMessage) => {
    let payload: unknown;
    try {
      payload = JSON.parse(msg.data);
    } catch {
      return; // ignore non-JSON frames
    }
    switch (msg.event) {
      case "meta":
        handlers.onMeta?.(payload as MetaEvent);
        break;
      case "text":
        handlers.onText?.((payload as { delta: string }).delta);
        break;
      case "box":
        handlers.onBox?.(payload as GroundedBox);
        break;
      case "telemetry":
        handlers.onTelemetry?.(payload as Telemetry);
        break;
      case "error":
        handlers.onError?.((payload as { message: string }).message);
        break;
      case "done":
        finished = true;
        handlers.onDone?.();
        break;
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      for (const msg of parser.push(value)) dispatch(msg);
    }
    for (const msg of parser.end()) dispatch(msg);
    if (!finished) handlers.onDone?.();
  } finally {
    reader.releaseLock();
  }
}
