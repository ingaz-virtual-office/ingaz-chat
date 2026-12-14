#!/usr/bin/env python3
"""Read-only restore check: count rows in a decrypted backup and compare with the live DB.

Usage: restore_check.py <backup.jsonl> [--db]
  --db : also query the live database (SELECT count only) and compare per table.
Never writes to the database.
"""
import collections
import gzip
import json
import os
import sys
import urllib.request

path = sys.argv[1]
do_db = "--db" in sys.argv

opener = gzip.open if path.endswith(".gz") else open
counts = collections.Counter()
manifest = None
with opener(path, "rt", encoding="utf-8") as fh:
    for line in fh:
        line = line.strip()
        if not line:
            continue
        row = json.loads(line)
        t = row.get("table")
        if t == "_manifest":
            manifest = row.get("row")
            continue
        counts[t] += 1

total = sum(counts.values())
print(json.dumps({"file": os.path.basename(path), "total_rows": total, "per_table": dict(counts)}, ensure_ascii=False))
if manifest:
    print(json.dumps({"manifest_taken_at": manifest.get("taken_at"), "manifest_counts": manifest.get("counts")}, ensure_ascii=False))
    mc = manifest.get("counts") or {}
    diff = {t: (mc.get(t), counts.get(t)) for t in mc if int(mc.get(t) or 0) != counts.get(t, 0)}
    if diff:
        raise SystemExit(f"fatal: manifest does not match the rows in the file: {diff}")
    print("manifest matches the rows in the file")

if do_db:
    tok = os.environ["SB_MGMT_TOKEN"]
    ref = os.environ.get("SB_REF") or "wcydnnqmtbtouwcperwd"

    def q(sql):
        req = urllib.request.Request(
            f"https://api.supabase.com/v1/projects/{ref}/database/query",
            data=json.dumps({"query": sql}).encode(),
            headers={"Authorization": f"Bearer {tok}", "Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read().decode() or "[]")

    drift = []
    for t in sorted(counts):
        live = q(f"select count(*) as n from public.{t}")[0]["n"]
        ok = int(live) == counts[t]
        print(f"{t}: backup={counts[t]} live={live} {'OK' if ok else 'DRIFT'}")
        if not ok:
            drift.append(t)
    print("live-drift tables (expected only for append-only tables written since the dump): " + (", ".join(drift) or "none"))
