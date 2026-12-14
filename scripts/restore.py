#!/usr/bin/env python3
"""Restore an INGAZ Chat JSONL backup into the database via the Management API.

Usage:
  SB_MGMT_TOKEN=... python3 scripts/restore.py backup.jsonl            # everything
  SB_MGMT_TOKEN=... python3 scripts/restore.py backup.jsonl messages   # one table
"""
import gzip
import json
import os
import sys
import urllib.request

REF = os.environ.get("SB_REF", "wcydnnqmtbtouwcperwd")
TOKEN = os.environ["SB_MGMT_TOKEN"]
PATH = sys.argv[1]
ONLY = sys.argv[2] if len(sys.argv) > 2 else None

ORDER = [
    "profiles", "conversations", "conversation_members", "messages", "message_receipts",
    "message_reactions", "bots", "api_keys", "push_subscriptions", "fcm_tokens", "invites",
    "link_previews", "ai_usage", "bot_tests",
]


def query(sql):
    req = urllib.request.Request(
        f"https://api.supabase.com/v1/projects/{REF}/database/query",
        data=json.dumps({"query": sql}).encode(),
        headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=180) as r:
        return json.loads(r.read().decode())


def lit(v):
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return str(v)
    if isinstance(v, (dict, list)):
        return "'" + json.dumps(v, ensure_ascii=False).replace("'", "''") + "'::jsonb"
    return "'" + str(v).replace("'", "''") + "'"


def main():
    rows = {}
    opener = gzip.open if PATH.endswith(".gz") else open
    with opener(PATH, "rt", encoding="utf-8") as fh:
        for line in fh:
            rec = json.loads(line)
            t = rec["table"]
            if t == "_manifest":
                continue
            rows.setdefault(t, []).append(rec["row"])
    tables = [ONLY] if ONLY else [t for t in ORDER if t in rows]
    for t in tables:
        data = rows.get(t, [])
        if not data:
            print(f"{t}: nothing")
            continue
        cols = sorted({k for r in data for k in r})
        done = 0
        for i in range(0, len(data), 200):
            chunk = data[i:i + 200]
            values = ",".join("(" + ",".join(lit(r.get(c)) for c in cols) + ")" for r in chunk)
            sql = f"insert into public.{t} ({','.join(cols)}) values {values} on conflict do nothing"
            query(sql)
            done += len(chunk)
        print(f"{t}: restored {done}")


if __name__ == "__main__":
    main()
