"use client";

import { Loader2, Mic, Send, Square, Trash2, Upload, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";

import { cn } from "@/lib/utils";

const ACCEPTED = ["image/png", "image/jpeg", "image/webp"];
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_RECORDING_SECONDS = 30;

interface Props {
  imageFile: File | null;
  imageUrl: string | null;
  onImage: (file: File | null) => void;
  audioBlob: Blob | null;
  onAudio: (blob: Blob | null) => void;
  query: string;
  onQuery: (q: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  streaming: boolean;
}

/** Pick the best container the browser can record (Chrome/Firefox: WebM, Safari: MP4). */
function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  return candidates.find((t) => MediaRecorder.isTypeSupported(t));
}

export default function MediaUploader({
  imageFile,
  imageUrl,
  onImage,
  audioBlob,
  onAudio,
  query,
  onQuery,
  onSubmit,
  onCancel,
  streaming,
}: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // --- recording state ---------------------------------------------------
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const waveRef = useRef<HTMLCanvasElement>(null);

  const acceptFile = useCallback(
    (file: File | undefined) => {
      if (!file) return;
      if (!ACCEPTED.includes(file.type)) {
        setError("Please use a PNG, JPEG or WEBP image.");
        return;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        setError("Image is larger than 20 MB.");
        return;
      }
      setError(null);
      onImage(file);
    },
    [onImage],
  );

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    acceptFile(e.dataTransfer.files?.[0]);
  };

  // Paste an image straight from the clipboard (handy for UI screenshots).
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const item = Array.from(e.clipboardData?.items ?? []).find((i) => i.type.startsWith("image/"));
      const file = item?.getAsFile();
      if (file) acceptFile(new File([file], "pasted-image.png", { type: file.type }));
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [acceptFile]);

  // Object URL for the recorded clip; revoked whenever it changes.
  useEffect(() => {
    if (!audioBlob) {
      setAudioUrl(null);
      return;
    }
    const url = URL.createObjectURL(audioBlob);
    setAudioUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [audioBlob]);

  const teardownAudio = useCallback(() => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    audioCtxRef.current?.close().catch(() => undefined);
    audioCtxRef.current = null;
  }, []);

  useEffect(() => teardownAudio, [teardownAudio]);

  const drawWaveform = (analyser: AnalyserNode) => {
    const data = new Uint8Array(analyser.fftSize);
    const render = () => {
      // Look the canvas up every frame: it mounts on the render after
      // `recording` flips to true.
      const canvas = waveRef.current;
      const ctx = canvas?.getContext("2d");
      if (canvas && ctx) {
        analyser.getByteTimeDomainData(data);
        const { width, height } = canvas;
        ctx.clearRect(0, 0, width, height);
        ctx.lineWidth = 2;
        ctx.strokeStyle = "#dc2626";
        ctx.beginPath();
        const step = width / data.length;
        data.forEach((v, i) => {
          const y = (v / 255) * height;
          if (i === 0) ctx.moveTo(0, y);
          else ctx.lineTo(i * step, y);
        });
        ctx.stroke();
      }
      rafRef.current = requestAnimationFrame(render);
    };
    rafRef.current = requestAnimationFrame(render);
  };

  const startRecording = async () => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("This browser cannot record audio (needs https or localhost).");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mimeType = pickMimeType();
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      recorder.onstop = () => {
        const type = recorder.mimeType || mimeType || "audio/webm";
        onAudio(new Blob(chunks, { type }));
        teardownAudio();
        setRecording(false);
      };
      recorderRef.current = recorder;

      const audioCtx = new AudioContext();
      audioCtxRef.current = audioCtx;
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 1024;
      audioCtx.createMediaStreamSource(stream).connect(analyser);

      recorder.start(250);
      setRecording(true);
      setSeconds(0);
      onAudio(null);
      timerRef.current = setInterval(() => setSeconds((s) => s + 1), 1000);
      drawWaveform(analyser);
    } catch (err) {
      teardownAudio();
      setRecording(false);
      setError(err instanceof Error && err.name === "NotAllowedError" ? "Microphone permission was denied." : "Could not start recording.");
    }
  };

  const stopRecording = useCallback(() => {
    const rec = recorderRef.current;
    if (rec && rec.state === "recording") rec.stop();
  }, []);

  // Auto-stop at the time limit.
  useEffect(() => {
    if (recording && seconds >= MAX_RECORDING_SECONDS) stopRecording();
  }, [recording, seconds, stopRecording]);

  const mmss = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  return (
    <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
      <header className="border-b border-slate-100 px-5 py-3">
        <h2 className="text-sm font-semibold text-slate-800">Multimodal Input Tray</h2>
      </header>

      <div className="grid gap-4 p-4 sm:grid-cols-[180px_1fr]">
        {/* Dropzone + thumbnail */}
        <div
          role="button"
          tabIndex={0}
          aria-label="Upload image"
          data-testid="dropzone"
          onClick={() => fileInput.current?.click()}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") fileInput.current?.click();
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={cn(
            "group relative flex h-36 cursor-pointer flex-col items-center justify-center overflow-hidden rounded-xl border-2 border-dashed text-center transition-colors",
            dragging ? "border-indigo-500 bg-indigo-50" : "border-slate-300 bg-slate-50 hover:border-indigo-400",
          )}
        >
          {imageUrl ? (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={imageUrl} alt="Thumbnail preview" className="h-full w-full object-cover" />
              <button
                type="button"
                aria-label="Remove image"
                onClick={(e) => {
                  e.stopPropagation();
                  onImage(null);
                }}
                className="absolute right-1.5 top-1.5 rounded-full bg-black/60 p-1 text-white opacity-0 transition-opacity group-hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
              <span className="absolute bottom-0 left-0 right-0 truncate bg-black/55 px-2 py-0.5 text-[10px] text-white">
                {imageFile?.name}
              </span>
            </>
          ) : (
            <>
              <Upload className="mb-1 h-6 w-6 text-slate-400" />
              <p className="px-2 text-xs font-medium text-slate-600">Drop image or click</p>
              <p className="text-[10px] text-slate-400">PNG · JPEG · WEBP · paste</p>
            </>
          )}
          <input
            ref={fileInput}
            type="file"
            accept={ACCEPTED.join(",")}
            className="hidden"
            data-testid="file-input"
            onChange={(e) => {
              acceptFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </div>

        <div className="flex min-w-0 flex-col gap-3">
          {/* Recorder */}
          <div className="flex items-center gap-3 rounded-xl border border-slate-200 px-3 py-2">
            <button
              type="button"
              onClick={recording ? stopRecording : startRecording}
              disabled={streaming}
              aria-label={recording ? "Stop recording" : "Record voice query"}
              className={cn(
                "flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white transition-colors disabled:opacity-50",
                recording ? "bg-red-600 hover:bg-red-700" : "bg-slate-900 hover:bg-slate-700",
              )}
            >
              {recording ? <Square className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>
            {recording ? (
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <canvas ref={waveRef} width={240} height={36} className="h-9 min-w-0 flex-1" />
                <span className="flex items-center gap-1.5 font-mono text-sm text-red-600">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-red-600" />
                  {mmss}
                </span>
              </div>
            ) : audioUrl ? (
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <audio src={audioUrl} controls className="h-9 min-w-0 flex-1" />
                <button
                  type="button"
                  aria-label="Discard recording"
                  onClick={() => onAudio(null)}
                  className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <p className="text-sm text-slate-500">Record a voice query (up to {MAX_RECORDING_SECONDS}s)</p>
            )}
          </div>

          {/* Text fallback + submit */}
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!streaming) onSubmit();
            }}
          >
            <input
              value={query}
              onChange={(e) => onQuery(e.target.value)}
              placeholder="…or type a prompt, e.g. “Highlight cracks and rate severity”"
              className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
              data-testid="query-input"
            />
            {streaming ? (
              <button
                type="button"
                onClick={onCancel}
                className="inline-flex items-center gap-2 rounded-xl bg-slate-200 px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-300"
              >
                <Loader2 className="h-4 w-4 animate-spin" /> Stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={!imageFile || recording}
                className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40"
                data-testid="analyze-button"
              >
                <Send className="h-4 w-4" /> Analyze
              </button>
            )}
          </form>
          {error && <p className="text-xs text-red-600">{error}</p>}
        </div>
      </div>
    </section>
  );
}
