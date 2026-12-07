"use client";

import { Eye, EyeOff, ImageIcon, Scan } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { projectBox, renderedImageRect, type Rect } from "@/lib/projection";
import { SEVERITY_STYLES, type GroundedBox } from "@/lib/types";
import { cn } from "@/lib/utils";

interface Props {
  imageUrl: string | null;
  boxes: GroundedBox[];
  hoveredId: number | null;
  onHover: (id: number | null) => void;
  streaming: boolean;
}

interface Layout {
  clientWidth: number;
  clientHeight: number;
  naturalWidth: number;
  naturalHeight: number;
  rect: Rect;
}

const EMPTY_LAYOUT: Layout = {
  clientWidth: 0,
  clientHeight: 0,
  naturalWidth: 0,
  naturalHeight: 0,
  rect: { left: 0, top: 0, width: 0, height: 0 },
};

export default function GroundingCanvas({ imageUrl, boxes, hoveredId, onHover, streaming }: Props) {
  const imgRef = useRef<HTMLImageElement>(null);
  const [layout, setLayout] = useState<Layout>(EMPTY_LAYOUT);
  const [showBoxes, setShowBoxes] = useState(true);

  // Re-measure the *rendered image pixels* (not the container) on load and on
  // every resize. object-fit: contain letterboxes the photo, so the drawable
  // rect is offset from the element's corner.
  const measure = useCallback(() => {
    const img = imgRef.current;
    if (!img || !img.naturalWidth) return;
    const { clientWidth, clientHeight, naturalWidth, naturalHeight } = img;
    setLayout({
      clientWidth,
      clientHeight,
      naturalWidth,
      naturalHeight,
      rect: renderedImageRect(naturalWidth, naturalHeight, clientWidth, clientHeight, "contain"),
    });
  }, []);

  useLayoutEffect(() => {
    const img = imgRef.current;
    if (!img) return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(img);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [imageUrl, measure]);

  useEffect(() => {
    if (!imageUrl) setLayout(EMPTY_LAYOUT);
  }, [imageUrl]);

  const projected = useMemo(
    () => boxes.map((b) => ({ box: b, px: projectBox(b.box_2d, layout.rect) })),
    [boxes, layout.rect],
  );
  const hovered = projected.find((p) => p.box.id === hoveredId) ?? null;

  return (
    <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
      <header className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3">
        <div className="flex items-center gap-2">
          <Scan className="h-4 w-4 text-indigo-600" />
          <h2 className="text-sm font-semibold text-slate-800">Interactive Grounding Canvas</h2>
          {streaming && (
            <span className="ml-1 inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-600" /> detecting
            </span>
          )}
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={showBoxes}
          onClick={() => setShowBoxes((v) => !v)}
          className="inline-flex items-center gap-2 text-xs font-medium text-slate-600 hover:text-slate-900"
        >
          {showBoxes ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
          Boxes
          <span
            className={cn(
              "relative inline-flex h-5 w-9 items-center rounded-full transition-colors",
              showBoxes ? "bg-indigo-600" : "bg-slate-300",
            )}
          >
            <span
              className={cn(
                "inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform",
                showBoxes ? "translate-x-4" : "translate-x-0.5",
              )}
            />
          </span>
        </button>
      </header>

      <div className="p-4">
        {!imageUrl ? (
          <div className="flex h-72 flex-col items-center justify-center gap-2 rounded-xl bg-slate-50 text-slate-400">
            <ImageIcon className="h-8 w-8" />
            <p className="text-sm">Upload an image to start grounding</p>
          </div>
        ) : (
          <div className="relative flex justify-center rounded-xl bg-slate-900/95" data-testid="canvas-stage">
            <div className="relative w-full">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                ref={imgRef}
                src={imageUrl}
                alt="Uploaded image under analysis"
                onLoad={measure}
                className="block h-[min(70vh,640px)] w-full select-none object-contain"
                draggable={false}
              />

              {showBoxes && layout.rect.width > 0 && (
                <svg
                  className="pointer-events-none absolute inset-0"
                  width={layout.clientWidth}
                  height={layout.clientHeight}
                  aria-label="Bounding box overlay"
                >
                  {projected.map(({ box, px }) => {
                    const style = SEVERITY_STYLES[box.severity];
                    const active = hoveredId === box.id;
                    const dim = hoveredId !== null && !active;
                    return (
                      <g key={box.id} className="box-enter" style={{ opacity: dim ? 0.35 : 1 }}>
                        <rect
                          x={px.left}
                          y={px.top}
                          width={Math.max(px.width, 1)}
                          height={Math.max(px.height, 1)}
                          rx={4}
                          fill={style.stroke}
                          fillOpacity={active ? 0.22 : 0.1}
                          stroke={style.stroke}
                          strokeWidth={active ? 3.5 : 2.5}
                          className="pointer-events-auto cursor-crosshair transition-all"
                          onMouseEnter={() => onHover(box.id)}
                          onMouseLeave={() => onHover(null)}
                          data-testid="grounded-box"
                        />
                      </g>
                    );
                  })}
                </svg>
              )}

              {/* Label chips: HTML so text wraps/measures naturally. */}
              {showBoxes &&
                layout.rect.width > 0 &&
                projected.map(({ box, px }) => {
                  const style = SEVERITY_STYLES[box.severity];
                  const above = px.top > 24;
                  return (
                    <div
                      key={`label-${box.id}`}
                      className={cn(
                        "box-enter pointer-events-auto absolute max-w-[220px] truncate rounded-md px-1.5 py-0.5 text-[11px] font-semibold shadow",
                        style.chip,
                        hoveredId !== null && hoveredId !== box.id && "opacity-40",
                      )}
                      style={{ left: px.left, top: above ? px.top - 22 : px.top + 4 }}
                      onMouseEnter={() => onHover(box.id)}
                      onMouseLeave={() => onHover(null)}
                    >
                      {box.id}. {box.label}
                    </div>
                  );
                })}

              {/* Hover inspection tooltip */}
              {showBoxes && hovered && (
                <div
                  className="pointer-events-none absolute z-10 w-60 rounded-lg border border-slate-200 bg-white/95 p-3 text-xs text-slate-700 shadow-xl backdrop-blur"
                  style={{
                    left: Math.max(0, Math.min(hovered.px.left, layout.clientWidth - 248)),
                    top: Math.max(0, Math.min(hovered.px.bottom + 8, layout.clientHeight - 120)),
                  }}
                >
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">{hovered.box.label}</span>
                    <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-bold", SEVERITY_STYLES[hovered.box.severity].chip)}>
                      {hovered.box.severity}
                    </span>
                  </div>
                  <div className="font-mono text-[11px] leading-5">
                    <div>box_2d: [{hovered.box.box_2d.join(", ")}]</div>
                    <div>
                      px: x {Math.round(hovered.px.left)}–{Math.round(hovered.px.right)}, y {Math.round(hovered.px.top)}–
                      {Math.round(hovered.px.bottom)}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {imageUrl && layout.naturalWidth > 0 && (
          <p className="mt-2 text-right font-mono text-[11px] text-slate-400" data-testid="render-metrics">
            natural {layout.naturalWidth}×{layout.naturalHeight} · rendered {Math.round(layout.rect.width)}×
            {Math.round(layout.rect.height)} @ ({Math.round(layout.rect.left)}, {Math.round(layout.rect.top)}) ·{" "}
            {boxes.length} box{boxes.length === 1 ? "" : "es"}
          </p>
        )}
      </div>
    </section>
  );
}
