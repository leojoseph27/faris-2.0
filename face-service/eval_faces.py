"""
Offline accuracy/speed evaluation of the FARIS face pipeline on REAL images.

    python eval_faces.py <root> [--unknown <dir>] [--enrol 3] [--calib 2]

<root>/<person>/*.jpg   >=  enrol + calib + 2 images per person (use different
                           sessions/lighting if you have them). Per person the
                           images are split into three DISJOINT sets:
                             enrolment (templates) | calibration | evaluation
<unknown>/*.jpg         faces of people who are NOT enrolled.

Thresholds are chosen on the calibration split only, then reported on the
evaluation split, including degraded variants (blur, dark, bright, low-res).
Self-matching an enrolment image against itself is never counted.
"""
import argparse, glob, os, statistics as st, time
import cv2, numpy as np
import app, matching as M


def load(path):
    b = open(path, "rb").read()
    return b


def variants(img):
    yield "clean", img
    yield "blur", cv2.GaussianBlur(img, (0, 0), 3)
    yield "dark", np.clip(img.astype(np.float32) * 0.45, 0, 255).astype("uint8")
    yield "bright", np.clip(img.astype(np.float32) * 1.7 + 25, 0, 255).astype("uint8")
    h, w = img.shape[:2]
    yield "lowres", cv2.resize(cv2.resize(img, (max(w // 3, 32), max(h // 3, 32))), (w, h))


def emb_of(img):
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 90])
    t = time.perf_counter()
    issues, vec, found = app.prepare(buf.tobytes())
    return issues, vec, found, (time.perf_counter() - t) * 1000


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("root"); ap.add_argument("--unknown"); ap.add_argument("--enrol", type=int, default=3); ap.add_argument("--calib", type=int, default=2)
    a = ap.parse_args()
    people = {}
    for d in sorted(p for p in glob.glob(os.path.join(a.root, "*")) if os.path.isdir(p)):
        files = sorted(glob.glob(os.path.join(d, "*.[jp][pn]g")))
        if len(files) >= a.enrol + a.calib + 1:
            people[os.path.basename(d)] = files
    print(f"{len(people)} people with enough images")
    names = list(people)
    gal = M.Gallery(); cal = {}; ev = {}
    for i, n in enumerate(names):
        f = people[n]
        enrol = [emb_of(cv2.imread(x))[1] for x in f[: a.enrol]]
        enrol = [e for e in enrol if e is not None]
        if len(enrol) < 2: print("skip (bad enrolment):", n); continue
        gal.add(i, n, enrol)
        cal[i] = f[a.enrol: a.enrol + a.calib]; ev[i] = f[a.enrol + a.calib:]
    unk = sorted(glob.glob(os.path.join(a.unknown, "*.[jp][pn]g"))) if a.unknown else []

    def scores(paths, label, tf=None):
        out = []
        for p in paths:
            img = cv2.imread(p)
            for vn, vi in ([("clean", img)] if tf is None else [(k, v) for k, v in variants(img) if k == tf]):
                iss, vec, found, ms = emb_of(vi)
                out.append((label, vn, vec, iss, found, ms))
        return out

    cal_g = [x for i, ps in cal.items() for x in scores(ps, i)]
    cal_i = [x for x in scores(unk[: len(unk) // 2], None)]
    gen = sorted(M.person_scores(v, gal)[l] for l, _, v, *_ in cal_g if v is not None and l in gal.people)
    imp = sorted(max(M.person_scores(x[2], gal).values()) for x in cal_i if x[2] is not None)
    # impostors from other enrolled people too
    cross = []
    for l, _, v, *_ in cal_g:
        if v is None: continue
        s = M.person_scores(v, gal); s.pop(l, None); cross.append(max(s.values()))
    print(f"calibration: genuine median={st.median(gen):.3f} min={min(gen):.3f} | cross-person max-impostor p99={np.percentile(cross,99):.3f} max={max(cross):.3f}" + (f" | unknown max={max(imp):.3f}" if imp else ""))
    worst = max(cross + imp)
    acc = min(0.95, max(0.40, round(worst + 0.05, 2)))
    if worst + 0.05 > 0.95: print("WARNING: impostor scores overlap genuine scores - this model/data cannot separate identities safely")
    pol = M.Policy(accept=acc, floor=min(0.363, acc - 0.05), margin=0.08, single_frame_bonus=0.05)
    print(f"chosen (from calibration only): FACE_ACCEPT={pol.accept} FACE_FLOOR={pol.floor} FACE_MARGIN={pol.margin}")

    print("\nEVALUATION (disjoint images)   outcome rates; 'wrong' = confidently assigned to another person")
    for vn in ["clean", "blur", "dark", "bright", "lowres"]:
        rows = []
        for i, ps in ev.items():
            rows += scores(ps, i, tf=vn)
        ok = wrong = unc = nom = poor = nf = 0; ts = []
        for l, _, v, iss, found, ms in rows:
            ts.append(ms)
            if not found: nf += 1; continue
            if v is None: poor += 1; continue
            d = M.decide([v], gal, pol)
            if d.status == "match": ok += d.user_id == l; wrong += d.user_id != l
            elif d.status == "uncertain": unc += 1
            else: nom += 1
        n = max(len(rows), 1)
        print(f"  {vn:7s} n={n:3d} correct={ok/n:6.1%} WRONG(false accept)={wrong/n:6.1%} uncertain={unc/n:6.1%} no_match={nom/n:6.1%} poor_quality={poor/n:6.1%} no_face={nf/n:6.1%}  prep ms mean={st.mean(ts):.0f} p95={np.percentile(ts,95):.0f}")
    if unk:
        rows = scores(unk[len(unk) // 2:], None)
        fa = sum(1 for r in rows if r[2] is not None and M.decide([r[2]], gal, pol).status == "match")
        print(f"  unknown faces (not enrolled): n={len(rows)} falsely matched={fa} ({fa/max(len(rows),1):.1%})")


if __name__ == "__main__":
    main()
