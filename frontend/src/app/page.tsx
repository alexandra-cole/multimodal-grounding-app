"use client";

import { Radio, ScanSearch } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import GroundingCanvas from "@/components/GroundingCanvas";
import MediaUploader from "@/components/MediaUploader";
import StreamingConsole from "@/components/StreamingConsole";
import { streamAnalyze } from "@/lib/sse_client";
import type { GroundedBox, RunStatus, Telemetry } from "@/lib/types";
import { cn } from "@/lib/utils";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

interface Health {
  status: string;
  provider: string;
  model: string;
  mock: boolean;
}

export default function Home() {
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [query, setQuery] = useState("");

  const [status, setStatus] = useState<RunStatus>("idle");
  const [text, setText] = useState("");
  const [transcription, setTranscription] = useState<string | null>(null);
  const [intent, setIntent] = useState<string | null>(null);
  const [boxes, setBoxes] = useState<GroundedBox[]>([]);
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mock, setMock] = useState(false);
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [liveMs, setLiveMs] = useState(0);
  const [clientTtftMs, setClientTtftMs] = useState<number | null>(null);
  const [health, setHealth] = useState<Health | null | "offline">(null);

  const controllerRef = useRef<AbortController | null>(null);
  const startRef = useRef(0);

  // Backend health / model badge
  useEffect(() => {
    fetch(`${API_URL}/health`)
      .then((r) => r.json())
      .then((h: Health) => setHealth(h))
      .catch(() => setHealth("offline"));
  }, []);

  // One object URL per image, revoked on change/unmount (no blob leaks).
  useEffect(() => {
    if (!imageFile) {
      setImageUrl(null);
      return;
    }
    const url = URL.createObjectURL(imageFile);
    setImageUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [imageFile]);

  // Live elapsed timer while streaming
  useEffect(() => {
    if (status !== "streaming") return;
    const id = setInterval(() => setLiveMs(performance.now() - startRef.current), 100);
    return () => clearInterval(id);
  }, [status]);

  // Abort any in-flight stream on unmount
  useEffect(() => () => controllerRef.current?.abort(), []);

  const resetRun = () => {
    setText("");
    setTranscription(null);
    setIntent(null);
    setBoxes([]);
    setTelemetry(null);
    setError(null);
    setHoveredId(null);
    setLiveMs(0);
    setClientTtftMs(null);
  };

  const handleImage = useCallback((file: File | null) => {
    controllerRef.current?.abort();
    setImageFile(file);
    resetRun();
    setStatus("idle");
  }, []);

  const runAnalysis = async () => {
    if (!imageFile) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;

    resetRun();
    setStatus("streaming");
    startRef.current = performance.now();
    let gotFirstToken = false;
    const markFirstToken = () => {
      if (!gotFirstToken) {
        gotFirstToken = true;
        setClientTtftMs(performance.now() - startRef.current);
      }
    };

    try {
      await streamAnalyze(
        { apiUrl: API_URL, image: imageFile, audio: audioBlob, query, signal: controller.signal },
        {
          onMeta: (m) => {
            if (m.transcription !== undefined) setTranscription(m.transcription);
            if (m.intent) setIntent(m.intent);
            if (m.mock !== undefined) setMock(m.mock);
          },
          onText: (delta) => {
            markFirstToken();
            setText((prev) => prev + delta);
          },
          onBox: (box) => {
            markFirstToken();
            setBoxes((prev) => [...prev, box]);
          },
          onTelemetry: (t) => setTelemetry(t),
          onError: (msg) => setError(msg),
        },
      );
      setLiveMs(performance.now() - startRef.current);
      setStatus((s) => (s === "streaming" ? "done" : s));
    } catch (err) {
      if (controller.signal.aborted) {
        setStatus("cancelled");
        return;
      }
      setError(
        err instanceof TypeError
          ? `Cannot reach the backend at ${API_URL}. Is it running?`
          : err instanceof Error
            ? err.message
            : String(err),
      );
      setStatus("error");
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  };

  useEffect(() => {
    if (error && status === "done") setStatus("error");
  }, [error, status]);

  const cancel = () => {
    controllerRef.current?.abort();
    setStatus("cancelled");
  };

  const streaming = status === "streaming";

  return (
    <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:py-8">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 text-white shadow">
            <ScanSearch className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight text-slate-900">Field Inspection Grounding Assistant</h1>
            <p className="text-xs text-slate-500">Voice + image in · streamed analysis and bounding boxes out (SSE)</p>
          </div>
        </div>
        <BackendBadge health={health} />
      </header>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_400px]">
        <div className="flex min-w-0 flex-col gap-5">
          <MediaUploader
            imageFile={imageFile}
            imageUrl={imageUrl}
            onImage={handleImage}
            audioBlob={audioBlob}
            onAudio={setAudioBlob}
            query={query}
            onQuery={setQuery}
            onSubmit={runAnalysis}
            onCancel={cancel}
            streaming={streaming}
          />
          <GroundingCanvas
            imageUrl={imageUrl}
            boxes={boxes}
            hoveredId={hoveredId}
            onHover={setHoveredId}
            streaming={streaming}
          />
        </div>
        <div className="lg:sticky lg:top-6 lg:h-[calc(100vh-3rem)]">
          <StreamingConsole
            status={status}
            text={text}
            transcription={transcription}
            intent={intent}
            boxes={boxes}
            telemetry={telemetry}
            liveMs={liveMs}
            clientTtftMs={clientTtftMs}
            error={error}
            mock={mock}
            hoveredId={hoveredId}
            onHover={setHoveredId}
          />
        </div>
      </div>
    </main>
  );
}

function BackendBadge({ health }: { health: Health | null | "offline" }) {
  if (health === null) {
    return <span className="text-xs text-slate-400">Checking backend…</span>;
  }
  const offline = health === "offline";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium",
        offline
          ? "border-red-200 bg-red-50 text-red-700"
          : health.mock
            ? "border-amber-200 bg-amber-50 text-amber-800"
            : "border-emerald-200 bg-emerald-50 text-emerald-800",
      )}
      data-testid="backend-badge"
    >
      <Radio className="h-3.5 w-3.5" />
      {offline ? "Backend offline" : health.mock ? "Backend: mock mode" : `${health.model} · Whisper`}
    </span>
  );
}
