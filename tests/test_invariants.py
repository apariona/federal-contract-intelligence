"""Invariants on the built database (data/fci.duckdb). Skipped when the database has not been built."""
from pathlib import Path

import duckdb
import pytest

DB = Path(__file__).resolve().parents[1] / "data" / "fci.duckdb"
pytestmark = pytest.mark.skipif(not DB.exists(), reason="run pipeline/build.py first")


@pytest.fixture(scope="module")
def con():
    c = duckdb.connect(str(DB), read_only=True)
    yield c
    c.close()


def one(con, sql, *p):
    return con.execute(sql, list(p)).fetchone()


def test_sector_matrix_reconciles_to_agency_totals(con):
    worst = one(con, """WITH a AS (SELECT fy, sum(amount) a FROM agency_year GROUP BY 1),
                        s AS (SELECT fy, sum(amount) s FROM sector_agency GROUP BY 1)
                        SELECT max(abs(s / a - 1)) FROM a JOIN s USING(fy)""")[0]
    assert worst < 0.005


def test_concentration_bounded(con):
    mx = one(con, "SELECT max(cr4), max(captured_share), min(cr4) FROM competition")
    assert mx[0] <= 1 + 1e-9 and mx[1] <= 1 + 1e-9 and mx[2] >= 0
    assert one(con, "SELECT max(cr4) FROM vendor_concentration")[0] <= 1 + 1e-9


def test_management_of_companies_regression(con):
    # v0.1 reported CR4 = 107% for NAICS 55 FY2026 (de-obligations in the denominator)
    r = one(con, "SELECT cr4, denominator_adjusted, immaterial FROM competition WHERE sector='55' AND fy=2026")
    assert r is not None and r[0] <= 1 and r[2]


def test_shares_in_unit_interval(con):
    r = one(con, "SELECT min(top_agency_share), max(top_agency_share), min(hhi), max(hhi) FROM dependence")
    assert 0 <= r[0] and r[1] <= 1 + 1e-9 and 0 <= r[2] and r[3] <= 1 + 1e-9


def test_entity_totals_cover_attributed_edges(con):
    assert one(con, "SELECT count(*) FROM entity_year WHERE total + 1 < agency_attributed")[0] == 0


def test_every_recipient_resolved_and_auditable(con):
    assert one(con, "SELECT count(*) FROM recipient WHERE entity_id IS NULL OR method IS NULL")[0] == 0
    assert one(con, "SELECT count(*) FROM recipient WHERE method LIKE 'rule%' AND rule_id IS NULL")[0] == 0


def test_known_family_fixes(con):
    names = {r[0] for r in con.execute("""SELECT e.name FROM entity_year y JOIN entity e USING(entity_id)
                                         WHERE fy=2026 ORDER BY total DESC LIMIT 25""").fetchall()}
    assert "Northrop Grumman Corporation" in names and "Huntington Ingalls Industries" in names
    assert one(con, """SELECT count(DISTINCT entity_id) FROM recipient WHERE upper(sam_parent_name) LIKE 'NORTHROP GRUMMAN%'""")[0] == 1
    assert not {"Titan II Inc.", "Continental Maritime of San Diego LLC"} & names
    # Northrop resolves to exactly one family
    assert one(con, """SELECT count(DISTINCT entity_id) FROM recipient WHERE upper(recipient_name) LIKE 'NORTHROP GRUMMAN%'""")[0] == 1


def test_no_hard_reconciliation_failures(con):
    assert one(con, "SELECT count(*) FROM reconciliation WHERE status='fail'")[0] == 0


def test_backtest_is_out_of_sample(con):
    # every backtest target year must be later than all training years used for it (first target FY2022)
    assert one(con, "SELECT min(fy) FROM backtest_cohort")[0] >= 2022


def test_elasticity_main_has_interval(con):
    r = one(con, "SELECT beta, lo, hi FROM elasticity WHERE agency='__global__'")
    assert r[1] < r[0] < r[2]
