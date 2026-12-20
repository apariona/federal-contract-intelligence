"""API smoke tests: every endpoint answers, returns strict JSON (no NaN) and coherent simulator math."""
import json
from pathlib import Path

import pytest

DB = Path(__file__).resolve().parents[1] / "data" / "fci.duckdb"
pytestmark = pytest.mark.skipif(not DB.exists(), reason="run pipeline/build.py first")


@pytest.fixture(scope="module")
def client():
    from fastapi.testclient import TestClient
    from api.main import app
    return TestClient(app)


def strict(r):
    assert r.status_code == 200, r.text[:300]
    json.loads(r.text, parse_constant=lambda c: pytest.fail(f"non-standard JSON constant {c}"))
    return r.json()


@pytest.mark.parametrize("path", ["/api/meta", "/api/overview", "/api/network?top=60", "/api/emerging", "/api/sectors",
                                  "/api/sector/54", "/api/sector/55", "/api/agency/Department%20of%20Defense", "/api/search?q=lock",
                                  "/api/validation", "/api/elasticity",
                                  "/api/network?focus=A:Department%20of%20Energy"])
def test_endpoints(client, path):
    strict(client.get(path))


def test_entity_and_ego_network(client):
    hits = [h for h in strict(client.get("/api/search?q=northrop")) if h["kind"] == "entity"]
    d = strict(client.get(f"/api/entity/{hits[0]['id']}"))
    assert d["children"] and d["methods"]
    g = strict(client.get(f"/api/network?focus=E:{hits[0]['id']}"))
    assert any(n["id"] == "E:" + hits[0]["id"] for n in g["nodes"])


def test_simulator_decomposition_adds_up(client):
    for mode in ("proportional", "empirical"):
        d = strict(client.post("/api/simulate", json={"shocks": [{"agency": "Department of Defense", "pct": 10}], "mode": mode}))
        dec = d["decomposition"]
        assert abs(dec["named_proportional"] + dec["outside_named"] - dec["total"]) < 1
        assert abs(dec["named_proportional"] + dec["elasticity_gap"] - dec["named_modeled"]) < 1
        if mode == "proportional":
            assert abs(dec["elasticity_gap"]) < 1


def test_simulator_extreme_cut_is_bounded(client):
    d = strict(client.post("/api/simulate", json={"shocks": [{"agency": "Agency for International Development", "pct": -100}],
                                                 "mode": "empirical"}))
    for e in d["entities"]:
        assert e["delta"] >= -e["exposed"] - 1  # cannot lose more than the exposed obligations
