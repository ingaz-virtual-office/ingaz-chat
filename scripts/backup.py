#!/usr/bin/env python3
"""Logical backup of the INGAZ Chat database via the Supabase Management API.

Writes one gzipped JSONL file: each line is {"table": <name>, "row": {...}}.
No database password needed; only a Management API token (kept as a GitHub secret).
"""
import gzip
import json
import os
import sys
import time
import urllib.error
import urllib.request

REF = os.environ.get("SB_REF") or "wcydnnqmtbtouwcperwd"
TOKEN = os.environ["SB_MGMT_TOKEN"]
OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/backup.jsonl.gz"

TABLES = [
    "profiles", "conversations", "conversation_members", "messages", "message_receipts",
    "message_reactions", "bots", "ai_usage", "bot_tests", "api_keys", "push_subscriptions",
    "fcm_tokens", "invites", "link_previews",
]
PAGE = 5000


def query(sql: str):
    body = json.dumps({"query": sql}).encode()
    req = urllib.request.Request(
        f"https://api.supabase.com/v1/projects/{REF}/database/query",
        data=body,
        headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=180) as r:
        return json.loads(r.read().decode())


def dump_table(fh, table):
    offset = 0
    total = 0
    while True:
        sql = (
            "select row_to_json(x) as j from (select * from public.%s order by 1 limit %d offset %d) x"
            % (table, PAGE, offset)
        )
        try:
            rows = query(sql)
        except urllib.error.HTTPError as e:
            if e.code in (401, 403, 404):
                raise SystemExit(
                    f"fatal: management API error {e.code} on {table} - SB_MGMT_TOKEN or SB_REF is wrong"
                )
            print(f"skip {table}: {e}", file=sys.stderr)
            return 0
        except Exception as e:  # table may not exist yet
            print(f"skip {table}: {e}", file=sys.stderr)
            return 0
        if not isinstance(rows, list):
            print(f"skip {table}: unexpected response", file=sys.stderr)
            return total
        for r in rows:
            v = r["j"] if isinstance(r, dict) else r
            row = json.loads(v) if isinstance(v, str) else v
            fh.write(json.dumps({"table": table, "row": row}, ensure_ascii=False) + "\n")
        total += len(rows)
        if len(rows) < PAGE:
            break
        offset += PAGE
        time.sleep(0.2)
    return total


def main():
    counts = {}
    with gzip.open(OUT, "wt", encoding="utf-8") as fh:
        for t in TABLES:
            counts[t] = dump_table(fh, t)
        fh.write(json.dumps({"table": "_manifest", "row": {"taken_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "counts": counts}}, ensure_ascii=False) + "\n")
    if sum(counts.values()) == 0:
        raise SystemExit("fatal: backup produced 0 rows - refusing to publish an empty backup")
    print(json.dumps({"file": OUT, "counts": counts}))


if __name__ == "__main__":
    main()
