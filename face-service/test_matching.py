"""Decision-policy tests on SYNTHETIC unit vectors (mechanics only — they say
nothing about real-face accuracy; see eval_faces.py for that)."""
import numpy as np
from matching import Gallery, Policy, decide, enrolment_problems

rng = np.random.default_rng(7)
D = 128


def unit(v):
    return v / np.linalg.norm(v)


def person(n=3, spread=0.35):
    base = unit(rng.normal(size=D))
    return base, [unit(base + spread * unit(rng.normal(size=D))) for _ in range(n)]


def probe(base, spread=0.35):
    return unit(base + spread * unit(rng.normal(size=D)))


P = Policy(accept=0.5, floor=0.363, margin=0.08, single_frame_bonus=0.05)
people = [person() for _ in range(60)]
g = Gallery()
for i, (_, tpl) in enumerate(people):
    g.add(i, f"p{i}", tpl)


def run(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + (" " + detail if detail else ""))
    return ok


res = []
# genuine bursts -> match own id
hit = sum(decide([probe(people[i][0]) for _ in range(3)], g, P).user_id == i for i in range(60))
res.append(run("genuine bursts identify the right person", hit >= 55, f"{hit}/60"))
# impostor bursts (unknown people) -> never a match
fa = sum(decide([probe(person()[0]) for _ in range(3)], g, P).status == "match" for _ in range(500))
res.append(run("500 unknown-person bursts: no false match", fa == 0, f"false matches={fa}"))
# a wrong-person match never carries an id when not matched
d = decide([probe(unit(rng.normal(size=D)))], g, P)
res.append(run("non-match has no user id", d.user_id is None or d.status == "match"))
# two near-identical people -> margin rule refuses (uncertain), never picks one
b = unit(rng.normal(size=D)); twin = unit(b + 0.05 * unit(rng.normal(size=D)))
g2 = Gallery(); g2.add(1, "A", [unit(b + .1 * unit(rng.normal(size=D))) for _ in range(3)]); g2.add(2, "B", [unit(twin + .1 * unit(rng.normal(size=D))) for _ in range(3)])
st = [decide([unit(b + .1 * unit(rng.normal(size=D))) for _ in range(3)], g2, P).status for _ in range(50)]
res.append(run("look-alike pair is never confidently assigned", st.count("match") == 0, f"{dict((k, st.count(k)) for k in set(st))}"))
# burst frames pointing at different people -> uncertain
x, y = people[3][0], people[4][0]
d = decide([probe(x, .1), probe(y, .1), probe(x, .1)], g, P)
res.append(run("frames disagreeing -> not a match", d.status != "match", d.status + "/" + d.reason))
# single frame needs the higher bar
s = decide([people[5][1][0] * 0.0 + unit(people[5][0] + 0.05 * unit(rng.normal(size=D)))], g, P)
res.append(run("single very clean frame can match", s.status == "match", f"score={s.score:.2f}"))
# enrolment consistency: a stranger among the 3 captures is flagged
mix = [people[0][1][0].tolist(), people[0][1][1].tolist(), people[9][1][0].tolist()]
res.append(run("enrolment set with a different face is flagged", enrolment_problems(mix) == ["captures_inconsistent"]))
res.append(run("consistent enrolment passes", enrolment_problems([t.tolist() for t in people[0][1]]) == []))
print("ALL PASS" if all(res) else "SOME FAILED")
