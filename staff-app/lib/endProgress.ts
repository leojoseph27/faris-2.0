/**
 * Progress value of the End Task pill: a sequential 1% → 75% → 100%
 * counter that runs on its own clock and is gated by the real end
 * request.
 *
 *   Phase 1  loading     1%, 2%, 3% … 75%      about PHASE1_MS, one whole
 *                                               percent at a time
 *   Phase 2  holding     75%                   for as long as the server takes
 *   Phase 3  completing  76%, 77% … 100%       about PHASE3_MS, ONLY after
 *                                               finish() — the server's
 *                                               confirmation
 *
 * The animation never depends on the request, and the request can never
 * push it past 75% by itself:
 *
 *   - server confirms while still loading → Phase 1 runs on to 75% first,
 *     then Phase 3 starts at once;
 *   - server confirms while holding → Phase 3 starts at once;
 *   - server slow or never answering → the counter stays at 75%. There is
 *     no timeout, and nothing moves on without finish().
 *
 * reset() (failure, cancel, unmount) stops everything and returns to 1%.
 * A pending finish() then resolves `false`, so its caller does not go on
 * to the completed view.
 *
 * Each tick recomputes the value from elapsed time rather than adding a
 * step per tick, so a delayed or skipped tick cannot stall or slow the
 * counter.
 *
 * The value lives outside React state on purpose: only the End Task pill
 * subscribes (useSyncExternalStore), so the counter re-renders the pill,
 * not the whole task screen.
 */

export interface EndProgressSnapshot {
  /** Whole percent, 1–100. */
  value: number;
  /** 100% has been reached after the server's confirmation. */
  done: boolean;
}

export interface EndProgress {
  subscribe(listener: () => void): () => void;
  getSnapshot(): EndProgressSnapshot;
  /** Begin at 1% and start counting towards 75%. */
  start(): void;
  /**
   * The server confirmed the end. Resolves `true` once the counter has
   * run to 100% and shown it; `false` if the end was abandoned first.
   */
  finish(): Promise<boolean>;
  reset(): void;
}

const START_AT = 1;
/** Ceiling while the server has not answered. */
const HOLD_AT = 75;
const COMPLETE_AT = 100;

/** Phase 1: 1% → 75% (≈ 80ms per percent). */
const PHASE1_MS = 6000;
/** Phase 3: 75% → 100% (≈ 60ms per percent). */
const PHASE3_MS = 1500;
/** How long the full pill stays on screen before the completed view. */
const DONE_HOLD_MS = 300;
/** Well under the fastest step, so no percent is ever skipped. */
const TICK_MS = 40;

type Phase = "idle" | "loading" | "holding" | "completing" | "done";

export function createEndProgress(): EndProgress {
  let value = START_AT;
  let phase: Phase = "idle";
  let confirmed = false;
  let snapshot: EndProgressSnapshot = { value, done: false };
  const listeners = new Set<() => void>();

  let ticker: ReturnType<typeof setInterval> | null = null;
  let doneTimer: ReturnType<typeof setTimeout> | null = null;
  let phaseStartedAt = 0;
  let settle: ((completed: boolean) => void) | null = null;
  let finishPromise: Promise<boolean> | null = null;

  /** Notifies subscribers; one that throws must not take the counter
      down with it. */
  const emit = () => {
    snapshot = { value, done: phase === "done" };
    listeners.forEach((listener) => {
      try {
        listener();
      } catch {
        /* keep counting */
      }
    });
  };

  const stopTimers = () => {
    if (ticker !== null) clearInterval(ticker);
    if (doneTimer !== null) clearTimeout(doneTimer);
    ticker = null;
    doneTimer = null;
  };

  /** Ends a pending finish(): once, by arrival or by abandonment. */
  const resolveFinish = (completed: boolean) => {
    const resolve = settle;
    settle = null;
    finishPromise = null;
    resolve?.(completed);
  };

  /** The counter has reached 75%: wait for the server, or go on if it
      has already confirmed. */
  const reachedHold = () => {
    if (!confirmed) {
      phase = "holding";
      return;
    }
    phase = "completing";
    phaseStartedAt = performance.now();
  };

  /** 100%: show it briefly, then let the caller show the completed view. */
  const arrive = () => {
    stopTimers();
    phase = "done";
    value = COMPLETE_AT;
    emit();
    doneTimer = setTimeout(() => {
      doneTimer = null;
      resolveFinish(true);
    }, DONE_HOLD_MS);
  };

  const tick = () => {
    const elapsed = performance.now() - phaseStartedAt;
    if (phase === "loading") {
      const next = Math.min(
        HOLD_AT,
        START_AT + Math.floor((elapsed / PHASE1_MS) * (HOLD_AT - START_AT)),
      );
      if (next > value) {
        value = next;
        emit();
      }
      if (value >= HOLD_AT) reachedHold();
    } else if (phase === "completing") {
      const next = Math.min(
        COMPLETE_AT,
        HOLD_AT + Math.floor((elapsed / PHASE3_MS) * (COMPLETE_AT - HOLD_AT)),
      );
      if (next > value) {
        value = next;
        emit();
      }
      if (value >= COMPLETE_AT) arrive();
    }
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    start() {
      stopTimers();
      resolveFinish(false);
      confirmed = false;
      value = START_AT;
      phase = "loading";
      phaseStartedAt = performance.now();
      emit();
      ticker = setInterval(tick, TICK_MS);
    },
    finish() {
      if (finishPromise) return finishPromise;
      if (phase === "idle") return Promise.resolve(false);
      finishPromise = new Promise<boolean>((resolve) => {
        settle = resolve;
      });
      confirmed = true;
      if (phase === "holding") {
        phase = "completing";
        phaseStartedAt = performance.now();
      }
      return finishPromise;
    },
    reset() {
      stopTimers();
      resolveFinish(false);
      confirmed = false;
      value = START_AT;
      phase = "idle";
      emit();
    },
  };
}
