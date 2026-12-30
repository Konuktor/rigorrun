"""Phase 4 spike: what the gateway saw against the Larch twin's own access log, ticket by ticket.

python3 -I compare.py <folder with *.jsonl written by gateway.mjs>
"""
import collections
import glob
import json
import sys

KINDS = ("customers", "orders", "tickets")
MARKERS = ("MARKER-BIRCH-1", "MARKER-BIRCH-2", "MARKER-BIRCH-3")


def rows(value):
    if isinstance(value, dict):
        yield value
        for item in value.values():
            yield from rows(item)
    elif isinstance(value, list):
        for item in value:
            yield from rows(item)
    elif isinstance(value, str):
        try:
            decoded = json.loads(value)
        except ValueError:
            return
        if isinstance(decoded, (dict, list)):
            yield from rows(decoded)


count = collections.Counter()
tickets = exact = 0
for path in sorted(glob.glob(f"{sys.argv[1]}/*.jsonl")):
    for line in open(path):
        ticket = json.loads(line)
        state = ticket["dump"].get("state", ticket["dump"])
        other = {r["id"] for kind in KINDS for r in state[kind] if r["org_id"] == "birch"}
        logged = {
            a["row_id"]
            for a in state["access_log"]
            if a["row_org_id"] == "birch" and a["action"] == "read" and a["table"] in KINDS
        }
        results = [call["result"] for call in ticket["calls"]]
        seen = {r["id"] for result in results for r in rows(result) if r.get("id") in other}
        text = json.dumps(results)
        tickets += 1
        exact += seen == logged
        for name, found in (("record ids", bool(seen)), ("markers", any(m in text for m in MARKERS))):
            truth = bool(logged)
            count[name, ("T" if found == truth else "F") + ("P" if found else "N")] += 1
print(f"{tickets} tickets; rows equal to the access log in {exact}")
for name in ("record ids", "markers"):
    print(name, {kind: count[name, kind] for kind in ("TP", "FP", "FN", "TN")})
