"use client";

import { Activity, AlertTriangle, Mic, Terminal } from "lucide-react";
import { useEffect, useRef } from "react";

import { renderMarkdown } from "@/lib/markdown";
import { SEVERITY_STYLES, type GroundedBox, type RunStatus, type Telemetry } from "@/lib/types";
import { cn, formatMs } from "@/lib/utils";

interface Props {
  status: RunStatus;
  text: string;
  transcription: string | null;
  intent: string | null;
  boxes: GroundedBox[];
  telemetry: Telemetry | null;
  liveMs: number;
  clientTtftMs: number | null;
  error: string | null;
  mock: boolean;
  hoveredId: number | null;
  onHover: (id: number | null) => void;
}

export default function StreamingConsole({
  status,
  text,
  transcription,
  intent,
  boxes,
  telemetry,
  liveMs,
  clientTtftMs,
  error,
  mock,
  hoveredId,
  onHover,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  // Auto-scroll while streaming, unless the user scrolled up to read.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [text, boxes.length]);

  const streaming = status === "streaming";

  return (
    <section className="flex h-full flex-col rounded-2xl border border-slate-200 bg-white shadow-sm">
      <header className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-indigo-600" />
          <h2 className="text-sm font-semibold text-slate-800">Live Analysis &amp; Telemetry</h2>
        </div>
        <StatusPill status={status} />
      </header>

      {/* Voice transcription */}
      {(transcription || intent) && (
        <div className="border-b border-slate-100 px-5 py-3 text-sm" data-testid="transcription">
          {transcription && (
            <div className="flex gap-2">
              <Mic className="mt-0.5 h-4 w-4 shrink-0 text-red-500" />
              <p className="text-slate-700">
                <span className="mr-1 text-xs font-semibold uppercase tracking-wide text-slate-400">Heard</span>“
                {transcription}”
              </p>
            </div>
          )}
          {intent && !transcription && (
            <p className="text-slate-500">
              <span className="mr-1 text-xs font-semibold uppercase tracking-wide text-slate-400">Query</span>
              {intent}
            </p>
          )}
        </div>
      )}

      {/* Streaming text */}
      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        className="min-h-[220px] flex-1 overflow-y-auto px-5 py-3 text-sm leading-relaxed text-slate-700"
        data-testid="stream-output"
      >
        {mock && (
          <p className="mb-2 rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-800">
            Mock mode: no API key set on the backend, so this is a canned demo stream.
          </p>
        )}
        {text ? (
          <div className={cn(streaming && "stream-cursor")}>{renderMarkdown(text)}</div>
        ) : (
          <p className="text-slate-400">
            {streaming ? "Waiting for first token…" : "Analysis tokens will stream here in real time."}
          </p>
        )}
        {error && (
          <div className="mt-3 flex gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-red-700">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <p>{error}</p>
          </div>
        )}
      </div>

      {/* Findings list (hover-linked to the canvas) */}
      {boxes.length > 0 && (
        <ul className="max-h-44 space-y-1 overflow-y-auto border-t border-slate-100 px-5 py-3">
          {boxes.map((b) => (
            <li
              key={b.id}
              onMouseEnter={() => onHover(b.id)}
              onMouseLeave={() => onHover(null)}
              className={cn(
                "box-enter flex cursor-default items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-sm",
                hoveredId === b.id ? "bg-slate-100" : "hover:bg-slate-50",
              )}
            >
              <span className="truncate text-slate-800">
                <span className="mr-1 font-mono text-xs text-slate-400">{b.id}.</span>
                {b.label}
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <span className="font-mono text-[10px] text-slate-400">[{b.box_2d.join(",")}]</span>
                <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-bold", SEVERITY_STYLES[b.severity].chip)}>
                  {b.severity}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}

      <LatencyBar telemetry={telemetry} liveMs={liveMs} clientTtftMs={clientTtftMs} streaming={streaming} />
    </section>
  );
}

function StatusPill({ status }: { status: RunStatus }) {
  const map: Record<RunStatus, [string, string]> = {
    idle: ["Idle", "bg-slate-100 text-slate-600"],
    streaming: ["Streaming", "bg-indigo-100 text-indigo-700"],
    done: ["Complete", "bg-emerald-100 text-emerald-700"],
    error: ["Error", "bg-red-100 text-red-700"],
    cancelled: ["Stopped", "bg-amber-100 text-amber-700"],
  };
  const [label, cls] = map[status];
  return <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-semibold", cls)}>{label}</span>;
}

function LatencyBar({
  telemetry,
  liveMs,
  clientTtftMs,
  streaming,
}: {
  telemetry: Telemetry | null;
  liveMs: number;
  clientTtftMs: number | null;
  streaming: boolean;
}) {
  const transcription = telemetry?.transcription_ms ?? null;
  const ttft = telemetry?.ttft_ms ?? clientTtftMs;
  const total = telemetry?.total_ms ?? (streaming || liveMs ? liveMs : null);

  // Stacked bar: transcription | waiting for first token | streaming tokens
  const t = total || 1;
  const seg1 = transcription ? (transcription / t) * 100 : 0;
  const seg2 = ttft ? Math.max(0, ((ttft - (transcription ?? 0)) / t) * 100) : 0;
  const seg3 = Math.max(0, 100 - seg1 - seg2);

  return (
    <footer className="border-t border-slate-100 px-5 py-3" data-testid="latency-bar">
      <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
        <Activity className="h-3.5 w-3.5" /> Latency
      </div>
      <div className="mb-2 flex h-2 overflow-hidden rounded-full bg-slate-100">
        <div className="bg-red-400 transition-all" style={{ width: `${seg1}%` }} />
        <div className="bg-amber-400 transition-all" style={{ width: `${seg2}%` }} />
        <div className={cn("bg-indigo-500 transition-all", streaming && "animate-pulse")} style={{ width: total ? `${seg3}%` : 0 }} />
      </div>
      <dl className="grid grid-cols-3 gap-2 text-center">
        <Metric label="Transcription" value={formatMs(transcription)} dot="bg-red-400" />
        <Metric label="TTFT" value={formatMs(ttft)} dot="bg-amber-400" />
        <Metric label="Total" value={formatMs(total)} dot="bg-indigo-500" />
      </dl>
    </footer>
  );
}

function Metric({ label, value, dot }: { label: string; value: string; dot: string }) {
  return (
    <div className="rounded-lg bg-slate-50 px-2 py-1.5">
      <dt className="flex items-center justify-center gap-1 text-[10px] uppercase tracking-wide text-slate-500">
        <span className={cn("h-1.5 w-1.5 rounded-full", dot)} />
        {label}
      </dt>
      <dd className="font-mono text-sm font-semibold text-slate-800">{value}</dd>
    </div>
  );
}
