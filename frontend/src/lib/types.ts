import type { Box2D } from "./projection";

export type Severity = "LOW" | "MED" | "HIGH";

export interface GroundedBox {
  id: number;
  label: string;
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
  severity: Severity;
  box_2d: Box2D;
}

export interface MetaEvent {
  transcription?: string;
  transcription_ms?: number;
  intent?: string;
  model?: string;
  mock?: boolean;
  image?: { width: number; height: number; original_width: number; original_height: number };
  preprocess_ms?: number;
}

export interface Telemetry {
  transcription_ms: number | null;
  ttft_ms: number | null;
  total_ms: number;
  image_width: number;
  image_height: number;
  model: string;
  mock: boolean;
}

export type RunStatus = "idle" | "streaming" | "done" | "error" | "cancelled";

export const SEVERITY_STYLES: Record<Severity, { stroke: string; chip: string; label: string }> = {
  HIGH: { stroke: "#dc2626", chip: "bg-red-600 text-white", label: "High" },
  MED: { stroke: "#d97706", chip: "bg-amber-500 text-white", label: "Medium" },
  LOW: { stroke: "#059669", chip: "bg-emerald-600 text-white", label: "Low" },
};
