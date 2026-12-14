#!/usr/bin/env python3
"""Email the encrypted backup file as an attachment via Resend (free plan).

Env: RESEND_API_KEY (required), BACKUP_EMAIL_TO, BACKUP_EMAIL_FROM.
Free-plan note: onboarding@resend.dev can only send to the Resend account owner's address.
Fails loudly (non-zero exit) when the send does not succeed, so the workflow turns red.
"""
import base64
import json
import os
import re
import sys
import urllib.error
import urllib.request

KEY = os.environ.get("RESEND_API_KEY") or ""
TO = os.environ.get("BACKUP_EMAIL_TO") or "moustafashehata535@gmail.com"
FROM = os.environ.get("BACKUP_EMAIL_FROM") or "INGAZ Chat <onboarding@resend.dev>"

if not KEY:
    raise SystemExit("fatal: RESEND_API_KEY is not set - refusing to skip the off-GitHub copy silently")

path = sys.argv[1]
name = os.path.basename(path)
raw = open(path, "rb").read()
if len(raw) < 1024:
    raise SystemExit(f"fatal: {name} is only {len(raw)} bytes - looks empty, not emailing it")

m = re.search(r"(\d{4})(\d{2})(\d{2})", name)
date = f"{m.group(1)}-{m.group(2)}-{m.group(3)}" if m else "unknown"

body = {
    "from": FROM,
    "to": [TO],
    "subject": f"Ingaz Chat Backup {date}",
    "text": (
        "Daily encrypted database backup (AES-256, pbkdf2).\n"
        f"File: {name}\nBytes: {len(raw)}\n"
        "Passphrase: vault entry 'Ingaz Chat - DB backup passphrase'.\n"
        "Second copy lives in the private repo ingaz-virtual-office/ingaz-chat-backups.\n"
    ),
    "attachments": [{"filename": name, "content": base64.b64encode(raw).decode()}],
}

req = urllib.request.Request(
    "https://api.resend.com/emails",
    data=json.dumps(body).encode(),
    headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json", "User-Agent": "ingaz-backup/1.0"},
    method="POST",
)
try:
    with urllib.request.urlopen(req, timeout=90) as r:
        print(r.read().decode())
except urllib.error.HTTPError as e:
    raise SystemExit(f"fatal: email send failed {e.code}: {e.read().decode()[:400]}")
except Exception as e:
    raise SystemExit(f"fatal: email send failed: {e}")
