/**
 * Progress value of the End Task indicator (1% → 75% → 100%).
 *
 * The indicator follows the real end lifecycle instead of a timer, so it
 * can never claim a completion the server has not confirmed:
 *
 *   start()     1%   "Yes, End Task" confirmed
 *   waiting()  75%   completion request sent to the server
 *   finish()  100%   server confirmed — the only caller allowed there
 *
 * Each step eases from wherever the bar currently is, so a request that
 * answers mid-animation continues smoothly to 100%. Once 75% is reached
 * the value holds there for as long as the server takes: there is no
 * timeout and nothing moves on its own.
 *
 * reset() drops back to 1% for the next attempt (a failed or cancelled end
 * never reaches 100%).
 *
 * The value lives outside React state on purpose: only the End Task
 * button's fill subscribes (useSyncExternalStore), so the animation does
 * not re-render the whole task screen on every frame. It is the only
 * writer of the fill's width — nothing in CSS moves it on its own.
 */

export interface EndProgressSnapshot {
  /** 1–100, already eased. */
  value: number;
  /** The value has reached 100% after finish(). */
  done: boolean;
}

export interface EndProgress {
  subscribe(listener: () => void): () => void;
  getSnapshot(): EndProgressSnapshot;
  /** Begin at 1%. */
  start(): void;
  /** Ease towards the 75% ceiling and hold there. */
  waiting(): void;
  /** Eases to 100%; resolves once the bar has arrived. */
  finish(): Promise<void>;
  reset(): void;
}

const START_AT = 1;
/** Ceiling while the server has not answered. */
const HOLD_AT = 75;
const COMPLETE_AT = 100;

/** The run from 1% to the 75% ceiling: slow enough to read as "working",
    and it holds there for as long as the server takes. */
const WAITING_MS = 5000;
const FINAL_MS = 800;
/** finish() also lands on 100% after this if animation frames are not
    being delivered (a backgrounded tab), so the confirmed completion
    still navigates on. */
const FINAL_FALLBACK_MS = FINAL_MS + 600;
/** How long the full bar stays on screen once the server has confirmed. */
const DONE_HOLD_MS = 250;

const easeInOutCubic = (p: number) =>
  p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;

export function createEndProgress(): EndProgress {
  let value = START_AT;
  let done = false;
  let snapshot: EndProgressSnapshot = { value, done };
  const listeners = new Set<() => void>();

  let frame = 0;
  let tweenFrom = value;
  let target = value;
  let durationMs = 0;
  let startedAt = 0;
  let settle: (() => void) | null = null;
  let finishPromise: Promise<void> | null = null;
  let settleTimer = 0;

  const emit = () => {
    snapshot = { value, done };
    listeners.forEach((listener) => listener());
  };

  /** Ends finish(): called once — by the arrival's hold timer or the
      no-animation-frames fallback. */
  const resolveSettled = () => {
    const resolve = settle;
    settle = null;
    finishPromise = null;
    clearTimeout(settleTimer);
    resolve?.();
  };

  const stopFrames = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };

  /** The bar has reached 100%: show it there for a moment before the
      caller swaps in the completed view, which would otherwise replace
      the card in the same frame and nobody would ever see it full. */
  const arrive = () => {
    stopFrames();
    value = COMPLETE_AT;
    done = true;
    emit();
    // Drop the no-frames fallback, so arrival happens only once.
    clearTimeout(settleTimer);
    settleTimer = window.setTimeout(resolveSettled, DONE_HOLD_MS);
  };

  const tick = (now: number) => {
    frame = 0;
    const p = durationMs <= 0 ? 1 : Math.min(1, (now - startedAt) / durationMs);
    value = p >= 1 ? target : tweenFrom + (target - tweenFrom) * easeInOutCubic(p);
    if (p >= 1 && target === COMPLETE_AT && settle) {
      arrive();
      return;
    }
    emit();
    if (p < 1) frame = requestAnimationFrame(tick);
  };

  const tweenTo = (next: number, ms: number) => {
    stopFrames();
    const reduceMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    tweenFrom = value;
    target = next;
    durationMs = reduceMotion ? 0 : ms;
    startedAt = performance.now();
    frame = requestAnimationFrame(tick);
  };

  /** A cancelled or failed end abandons a pending finish(): it never
      resolves, which is right — its caller must not go on to the
      completed view. */
  const clearSettlement = () => {
    settle = null;
    finishPromise = null;
    clearTimeout(settleTimer);
  };

  const backToStart = () => {
    clearSettlement();
    stopFrames();
    value = START_AT;
    done = false;
    emit();
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    start: backToStart,
    waiting() {
      if (done) return;
      tweenTo(HOLD_AT, WAITING_MS);
    },
    finish() {
      if (finishPromise) return finishPromise;
      finishPromise = new Promise<void>((resolve) => {
        settle = resolve;
      });
      // Guard against animation frames never arriving.
      settleTimer = window.setTimeout(arrive, FINAL_FALLBACK_MS);
      tweenTo(COMPLETE_AT, FINAL_MS);
      return finishPromise;
    },
    reset: backToStart,
  };
}
