"""The public static site must show what the API shows.

Runs web/tests/parity.ts (the browser-side code, under Node) on the static export and compares its output with the
Python API functions for the same parameters. Skips when Node or the export is missing."""
import json
import math
import shutil
import subprocess
from pathlib import Path

import pytest

from api import main as A

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "web" / "public" / "data"
NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(not NODE or not (DATA / "meta.json").exists(), reason="needs node and the static export")


def run_node(cases):
    r = subprocess.run([NODE, str(ROOT / "web" / "tests" / "parity.ts")], input=json.dumps(cases), capture_output=True,
                       text=True, encoding="utf-8", timeout=300)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def close(a, b, path="$"):
    if isinstance(a, float) or isinstance(b, float):
        assert a is not None and b is not None, f"{path}: {a} vs {b}"
        assert math.isclose(a, b, rel_tol=1e-6, abs_tol=1e-2), f"{path}: {a} vs {b}"
    elif isinstance(a, dict):
        assert set(a) == set(b), f"{path}: keys {set(a) ^ set(b)}"
        for k in a:
            close(a[k], b[k], f"{path}.{k}")
    elif isinstance(a, list):
        assert len(a) == len(b), f"{path}: len {len(a)} vs {len(b)}"
        for i, (x, y) in enumerate(zip(a, b)):
            close(x, y, f"{path}[{i}]")
    else:
        assert a == b, f"{path}: {a!r} vs {b!r}"


def norm(o):
    return json.loads(json.dumps(o, default=str))


def test_network_matches_api():
    m = A.meta()
    params = [dict(top=120, min_edge=2.5e7), dict(top=300, min_edge=5e6, fy=m["latest"] - 3),
              dict(top=80, min_edge=1e7, agency="Department of Energy"), dict(top=60, min_edge=1e6, sector="54"),
              dict(top=120, min_edge=2.5e7, focus="E:F:NORTHROP"), dict(top=120, min_edge=2.5e7, focus="A:Department of State")]
    got = run_node([{"kind": "network", "params": p} for p in params])
    for p, js in zip(params, got):
        py = norm(A.network(**{"fy": None, "agency": None, "sector": None, "focus": None, **p}))
        # node order is not meaningful (the layout sorts), so compare by id
        close({n["id"]: n for n in py["nodes"]}, {n["id"]: n for n in js["nodes"]}, f"{p} nodes")
        key = lambda l: (l["source"], l["target"])  # noqa: E731
        close(sorted(py["links"], key=key), sorted(js["links"], key=key), f"{p} links")
        assert len(js["nodes"]) > 5


def test_search_matches_api():
    qs = ["lockheed", "BOOZ", "department of", "health", "ZZQX"]
    for q, js in zip(qs, run_node([{"kind": "search", "q": q} for q in qs])):
        close(norm(A.search(q)), js, q)


def test_emerging_matches_api():
    params = [dict(min_recent=5e7), dict(min_recent=1e7, category="recent_surge"), dict(min_recent=2.5e8, category="sustained_growth")]
    for p, js in zip(params, run_node([{"kind": "emerging", "params": p} for p in params])):
        py = norm(A.emerging(p.get("category"), p["min_recent"]))
        for k in ("gainers", "losers", "counts", "base_years", "recent_years"):
            close(py[k], js[k], f"{p} {k}")
        assert set(py["sparks"]) == set(js["sparks"])


def test_simulator_matches_api():
    bodies = [{"shocks": [{"agency": "Department of Defense", "pct": 10}], "mode": "proportional"},
              {"shocks": [{"agency": "Department of Defense", "pct": -15}, {"agency": "NASA", "pct": 20}], "mode": "empirical"},
              {"shocks": [{"agency": "Department of Health and Human Services", "pct": -100}], "mode": "empirical"},
              {"shocks": [], "mode": "proportional"}]
    for b, js in zip(bodies, run_node([{"kind": "simulate", "body": b} for b in bodies])):
        close(norm(A.simulate(A.SimRequest(**b))), js, b["shocks"][0]["agency"] if b["shocks"] else "empty")


def test_entity_shards_and_slugs():
    import pipeline.export_static as X
    keys = ["F:NORTHROP", "F:HII", "U:ABC123"]
    assert run_node([{"kind": "bucket", "key": k} for k in keys]) == [X.bucket(k) for k in keys]
    prof = json.loads((DATA / "entity" / f"{X.bucket('F:NORTHROP')}.json").read_text(encoding="utf-8"))["F:NORTHROP"]
    assert prof["entity"]["name"] and prof["ueis"]
    assert (DATA / "agency" / f"{X.slug('Department of Defense')}.json").exists()
