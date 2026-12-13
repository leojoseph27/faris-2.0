"""
Identity decision policy for FARIS face verification (pure numpy, no I/O).

The service used to take the single closest stored template over ALL staff
and accept it when cosine >= 0.363. That value is SFace's 1:1 "same person?"
threshold; applied as a 1:N search it multiplies the false-accept chance by
the number of stored templates, and nothing stopped a near-miss from being
shown as a confident match. This policy replaces it:

  * one score per PERSON (mean of the best two of that person's templates),
    so a single poor enrolment image cannot carry a match on its own;
  * scores from every frame of a short burst are averaged, and every frame
    must independently point at the same person;
  * a match needs a high absolute score AND a clear margin over the
    best DIFFERENT person;
  * anything in between is "uncertain" (ask for another attempt); anything
    low is "no_match". Neither ever carries a name.

Thresholds are environment-configurable and MUST be calibrated on real
enrolments (see eval_faces.py); the defaults are deliberately strict.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field

import numpy as np


def _f(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, default))
    except ValueError:
        return default


@dataclass(frozen=True)
class Policy:
    accept: float = field(default_factory=lambda: _f("FACE_ACCEPT", 0.50))
    floor: float = field(default_factory=lambda: _f("FACE_FLOOR", 0.363))
    margin: float = field(default_factory=lambda: _f("FACE_MARGIN", 0.08))
    # A lone frame has no cross-frame agreement to lean on, so it must clear
    # a higher bar than a burst.
    single_frame_bonus: float = field(default_factory=lambda: _f("FACE_SINGLE_BONUS", 0.05))
    top_k: int = 2


DEFAULT_POLICY = Policy()


@dataclass
class Gallery:
    """person id -> (name, templates[n, d]) with L2-normalised rows."""

    people: dict[int, tuple[str, np.ndarray]] = field(default_factory=dict)

    def add(self, user_id: int, name: str, vectors: list[np.ndarray]) -> None:
        rows = [v / n for v in vectors if (n := float(np.linalg.norm(v))) > 0]
        if not rows:
            return
        mat = np.vstack(rows).astype(np.float32)
        if user_id in self.people:
            mat = np.vstack([self.people[user_id][1], mat])
        self.people[user_id] = (name, mat)

    @property
    def dim(self) -> int | None:
        for _, mat in self.people.values():
            return int(mat.shape[1])
        return None


def person_scores(emb: np.ndarray, gallery: Gallery, top_k: int = 2) -> dict[int, float]:
    """Per-person score of one L2-normalised embedding."""
    out: dict[int, float] = {}
    for uid, (_, mat) in gallery.people.items():
        if mat.shape[1] != emb.shape[0]:
            continue  # other embedding generation — never compare
        sims = np.sort(mat @ emb)[::-1]
        out[uid] = float(sims[: min(top_k, len(sims))].mean())
    return out


@dataclass
class Decision:
    status: str  # match | uncertain | no_match
    user_id: int | None
    score: float  # fused score of the best person (never shown with a name unless match)
    runner_up: float
    margin: float
    frames: int
    reason: str = ""


def decide(
    frame_embeddings: list[np.ndarray],
    gallery: Gallery,
    policy: Policy = DEFAULT_POLICY,
) -> Decision:
    if not frame_embeddings or not gallery.people:
        return Decision("no_match", None, 0.0, 0.0, 0.0, len(frame_embeddings), "empty")

    per_frame = [person_scores(e, gallery, policy.top_k) for e in frame_embeddings]
    ids = [u for u in per_frame[0] if all(u in pf for pf in per_frame)]
    if not ids:
        return Decision("no_match", None, 0.0, 0.0, 0.0, len(frame_embeddings), "dim_mismatch")

    fused = {u: float(np.mean([pf[u] for pf in per_frame])) for u in ids}
    ranked = sorted(fused.items(), key=lambda kv: kv[1], reverse=True)
    best_id, best = ranked[0]
    runner = ranked[1][1] if len(ranked) > 1 else 0.0
    margin = best - runner

    # Each frame's own favourite must be the fused favourite.
    tops = [max(pf, key=pf.get) for pf in per_frame]
    agree = all(t == best_id for t in tops)

    need = policy.accept + (policy.single_frame_bonus if len(frame_embeddings) < 2 else 0.0)

    if best < policy.floor:
        return Decision("no_match", None, best, runner, margin, len(frame_embeddings), "low_score")
    if best >= need and margin >= policy.margin and agree:
        return Decision("match", best_id, best, runner, margin, len(frame_embeddings), "")
    reason = (
        "frames_disagree" if not agree
        else "small_margin" if margin < policy.margin
        else "below_accept"
    )
    return Decision("uncertain", None, best, runner, margin, len(frame_embeddings), reason)


def enrolment_problems(embeddings: list[list[float]], min_pairwise: float = 0.45) -> list[str]:
    """Self-consistency of an enrolment set (all captures must be one face)."""
    arr = [np.asarray(e, dtype=np.float32) for e in embeddings]
    arr = [a / n for a in arr if (n := float(np.linalg.norm(a))) > 0]
    if len(arr) != len(embeddings) or len(arr) < 2:
        return ["invalid_embeddings"]
    low = [
        float(arr[i] @ arr[j])
        for i in range(len(arr))
        for j in range(i + 1, len(arr))
        if float(arr[i] @ arr[j]) < min_pairwise
    ]
    return ["captures_inconsistent"] if low else []
