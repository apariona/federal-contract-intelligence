"""Entity resolution: child recipients (UEIs) -> contractor families.

Precedence for each recipient and fiscal year:
  1. an `assign` rule in reference/corporate_families.csv whose FY window covers the year
  2. the SAM.gov parent in the recipient's USAspending profile, unless a `dissolve_parent`
     rule marks that parent as stale or as a financial sponsor
  3. the recipient itself (stand-alone)
then families whose normalized legal names are identical are merged.

Two bases are produced:
  current  : rules active in the latest fiscal year applied to every year (pro forma, today's owners)
  as_owned : rules active in each year (who owned the entity at the time)
Every recipient gets a resolution log line (method + rule id) so each mapping is auditable.
"""
from __future__ import annotations

import csv
import re
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path

RULES = Path(__file__).resolve().parent / "reference" / "corporate_families.csv"
JV = re.compile(r"\bJV\b|JOINT VENTURE|/")
DROP = {"THE", "INC", "INCORPORATED", "CORP", "CORPORATION", "CO", "COMPANY", "LLC", "LTD", "PLC",
        "LP", "HOLDING", "HOLDINGS", "GROUP"}


@dataclass
class Rule:
    rule_id: str
    action: str
    match_field: str
    pattern: re.Pattern
    family_id: str
    family_name: str
    from_fy: int | None
    to_fy: int | None
    source: str
    note: str

    def active(self, fy: int) -> bool:
        return (self.from_fy is None or fy >= self.from_fy) and (self.to_fy is None or fy <= self.to_fy)


def load_rules(path: Path = RULES) -> list[Rule]:
    out = []
    with path.open(newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            out.append(Rule(r["rule_id"], r["action"], r["match_field"], re.compile(r["pattern"]),
                            r["family_id"] and "F:" + r["family_id"], r["family_name"],
                            int(r["from_fy"]) if r["from_fy"] else None, int(r["to_fy"]) if r["to_fy"] else None,
                            r["source"], r["note"]))
    return out


def norm_name(n: str) -> str:
    toks = re.sub(r"[^A-Z0-9& ]", " ", (n or "").upper()).split()
    return " ".join(t for t in toks if t not in DROP) or (n or "").upper()


def resolve(recipients: list[dict], fys: list[int], pretty, size: dict[str, float], rules: list[Rule] | None = None):
    """recipients: dicts with recipient_id, name (raw), sam_parent_id, sam_parent_name.

    Returns (current: {rid: (entity_id, method, rule_id)}, as_owned: {(rid, fy): entity_id}, names: {entity_id: name},
    rule_hits: Counter)
    """
    rules = rules if rules is not None else load_rules()
    latest = max(fys)
    assign = [r for r in rules if r.action == "assign"]
    dissolve = [r for r in rules if r.action == "dissolve_parent"]
    hits: Counter = Counter()
    names: dict[str, str] = {}
    parent_name_votes: dict[str, Counter] = defaultdict(Counter)

    def base(rec) -> tuple[str, str, str]:
        pid, pname = rec.get("sam_parent_id"), rec.get("sam_parent_name")
        if pid and pname:
            d = next((r for r in dissolve if r.pattern.search(pname.upper())), None)
            if d:
                hits[d.rule_id] += 1
                return rec["recipient_id"], "standalone (parent dissolved)", d.rule_id
            parent_name_votes[pid][pname] += 1
            return pid, "sam_parent", ""
        return rec["recipient_id"], "standalone", ""

    def rule_for(rec, fy) -> Rule | None:
        nm = (rec.get("name") or "").upper()
        pn = (rec.get("sam_parent_name") or "").upper()
        for r in assign:
            if not r.active(fy):
                continue
            if r.match_field == "parent_name" and pn and r.pattern.search(pn):
                return r
            if r.match_field == "recipient_name" and not JV.search(nm) and r.pattern.search(nm):
                return r
        return None

    cur, owned = {}, {}
    for rec in recipients:
        rid = rec["recipient_id"]
        b = base(rec)
        names.setdefault(rid, pretty(rec.get("name")))
        r = rule_for(rec, latest)
        if r:
            hits[r.rule_id] += 1
            cur[rid] = (r.family_id, "rule", r.rule_id)
            names[r.family_id] = r.family_name
        else:
            cur[rid] = b
        seen = {r.rule_id} if r else set()
        for fy in fys:
            ry = rule_for(rec, fy)
            if ry:
                names[ry.family_id] = ry.family_name
                if ry.rule_id not in seen:  # count as-owned-only rules once per recipient
                    hits[ry.rule_id] += 1
                    seen.add(ry.rule_id)
            owned[(rid, fy)] = ry.family_id if ry else b[0]
    for pid, votes in parent_name_votes.items():
        names[pid] = pretty(votes.most_common(1)[0][0])

    # merge families with identical normalized names (rule families always win as the head)
    groups: dict[str, list[str]] = defaultdict(list)
    for e in set(v[0] for v in cur.values()) | set(owned.values()):
        groups[norm_name(names[e])].append(e)
    canon = {}
    for members in groups.values():
        head = sorted(members, key=lambda m: (not m.startswith("F:"), not m.endswith("-P"), -size.get(m, 0), m))[0]
        for m in members:
            canon[m] = head
    cur = {rid: (canon[e], m if canon[e] == e else (m + " + name merge"), rule) for rid, (e, m, rule) in cur.items()}
    owned = {k: canon[e] for k, e in owned.items()}
    return cur, owned, names, hits
