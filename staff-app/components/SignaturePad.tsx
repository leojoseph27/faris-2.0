"use client";

import { useCallback, useEffect, useImperativeHandle, useRef, useState, forwardRef } from "react";

/**
 * A signature box that works with a finger, a stylus or a mouse (pointer
 * events). The signature is kept as strokes in a 0..1 coordinate space, so
 * rotating the tablet or resizing the window redraws it exactly instead of
 * smearing or losing it. It is exported as a transparent PNG (navy ink) of a
 * fixed size, whatever the screen it was drawn on.
 *
 * `value` is a signature that was saved before (a draft being reopened): it
 * is shown underneath and kept in the export until Clear is pressed.
 */

export interface SignaturePadHandle {
  clear: () => void;
}

type Point = [number, number];

const EXPORT_W = 1200;
const EXPORT_H = 400;
const INK = "#14284B";

function drawStrokes(
  ctx: CanvasRenderingContext2D,
  strokes: Point[][],
  w: number,
  h: number,
  width: number,
) {
  ctx.strokeStyle = INK;
  ctx.fillStyle = INK;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const s of strokes) {
    if (s.length === 0) continue;
    if (s.length === 1) {
      ctx.beginPath();
      ctx.arc(s[0][0] * w, s[0][1] * h, width / 2, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(s[0][0] * w, s[0][1] * h);
    for (let i = 1; i < s.length - 1; i++) {
      // Quadratic smoothing through the midpoints keeps fast strokes round.
      const mx = ((s[i][0] + s[i + 1][0]) / 2) * w;
      const my = ((s[i][1] + s[i + 1][1]) / 2) * h;
      ctx.quadraticCurveTo(s[i][0] * w, s[i][1] * h, mx, my);
    }
    const last = s[s.length - 1];
    ctx.lineTo(last[0] * w, last[1] * h);
    ctx.stroke();
  }
}

const SignaturePad = forwardRef<
  SignaturePadHandle,
  {
    value?: string | null;
    /** Called when a stroke ends or the pad is cleared: a PNG data URL, or null when empty. */
    onChange: (dataUrl: string | null) => void;
    disabled?: boolean;
    /** Accessible name of the drawing area. */
    label: string;
    placeholder: React.ReactNode;
    clearLabel: React.ReactNode;
    invalid?: boolean;
    testId?: string;
  }
>(function SignaturePad({ value, onChange, disabled, label, placeholder, clearLabel, invalid, testId }, ref) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Point[][]>([]);
  const drawing = useRef<{ id: number } | null>(null);
  const baseImg = useRef<HTMLImageElement | null>(null);
  const [hasInk, setHasInk] = useState(Boolean(value));
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (baseImg.current && baseImg.current.complete) {
      ctx.drawImage(baseImg.current, 0, 0, canvas.width, canvas.height);
    }
    const dpr = canvas.width / (canvas.clientWidth || canvas.width);
    drawStrokes(ctx, strokes.current, canvas.width, canvas.height, 2.6 * dpr * 1.1);
  }, []);

  // Match the bitmap to the displayed size (and the device pixel ratio);
  // redraw from the strokes whenever it changes (rotation, keyboard, resize).
  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const fit = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const w = Math.max(1, Math.round(wrap.clientWidth * dpr));
      const h = Math.max(1, Math.round(wrap.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        redraw();
      }
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [redraw]);

  // A previously saved signature (draft reopened) is the starting image.
  useEffect(() => {
    if (!value) {
      if (strokes.current.length === 0) {
        baseImg.current = null;
        setHasInk(false);
        redraw();
      }
      return;
    }
    if (strokes.current.length > 0 || baseImg.current) return;
    const img = new Image();
    img.onload = () => {
      baseImg.current = img;
      setHasInk(true);
      redraw();
    };
    img.src = value;
  }, [value, redraw]);

  const exportPng = useCallback((): string | null => {
    if (strokes.current.length === 0 && !baseImg.current) return null;
    const out = document.createElement("canvas");
    out.width = EXPORT_W;
    out.height = EXPORT_H;
    const ctx = out.getContext("2d");
    if (!ctx) return null;
    if (baseImg.current) ctx.drawImage(baseImg.current, 0, 0, EXPORT_W, EXPORT_H);
    drawStrokes(ctx, strokes.current, EXPORT_W, EXPORT_H, 5);
    return out.toDataURL("image/png");
  }, []);

  const clear = useCallback(() => {
    strokes.current = [];
    baseImg.current = null;
    drawing.current = null;
    setHasInk(false);
    redraw();
    onChangeRef.current(null);
  }, [redraw]);

  useImperativeHandle(ref, () => ({ clear }), [clear]);

  const pos = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    return [x, y];
  };

  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled || drawing.current) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = { id: e.pointerId };
    strokes.current.push([pos(e)]);
    setHasInk(true);
    redraw();
  };
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current || drawing.current.id !== e.pointerId) return;
    e.preventDefault();
    const s = strokes.current[strokes.current.length - 1];
    // Coalesced events keep a fast stylus stroke smooth.
    const native = e.nativeEvent as PointerEvent;
    const events = native.getCoalescedEvents ? native.getCoalescedEvents() : [];
    const r = e.currentTarget.getBoundingClientRect();
    if (events.length > 0) {
      for (const ev of events) {
        s.push([
          Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)),
          Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)),
        ]);
      }
    } else {
      s.push(pos(e));
    }
    redraw();
  };
  const onUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current || drawing.current.id !== e.pointerId) return;
    drawing.current = null;
    redraw();
    onChangeRef.current(exportPng());
  };

  return (
    <div className="flex flex-col gap-[10px]" data-testid={testId}>
      <div
        ref={wrapRef}
        className={`relative h-[200px] w-full overflow-hidden rounded-[14px] border-2 border-dashed bg-white sm:h-[220px] ${
          invalid ? "border-[#C0392B]" : "border-[#AEB8CF]"
        }`}
      >
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={label}
          data-testid={testId ? `${testId}-canvas` : undefined}
          className={`absolute inset-0 h-full w-full ${disabled ? "cursor-not-allowed" : "cursor-crosshair"}`}
          style={{ touchAction: "none" }}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
        />
        {!hasInk && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-[6px] text-[#6B7894]">
            <svg viewBox="0 0 24 24" className="h-[34px] w-[34px]" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
            </svg>
            <span className="text-[15px] font-medium">{placeholder}</span>
          </div>
        )}
      </div>
      <div className="flex justify-end">
        <button
          type="button"
          onClick={clear}
          disabled={disabled || !hasInk}
          data-testid={testId ? `${testId}-clear` : undefined}
          className="min-h-[48px] min-w-[120px] rounded-[12px] border border-[#C9D1E3] bg-white px-[18px] text-[15px] font-semibold text-[#1B305C] transition active:scale-95 disabled:opacity-40"
        >
          {clearLabel}
        </button>
      </div>
    </div>
  );
});

export default SignaturePad;
