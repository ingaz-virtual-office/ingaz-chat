# Backup & restore scripts

Two small scripts, no dependencies beyond Python 3 and `openssl`.

## backup.py — dump the database

```bash
SB_MGMT_TOKEN=... python3 scripts/backup.py /tmp/ingaz-backup-$(date -u +%Y%m%d).jsonl.gz
```

- Reads every table listed in `TABLES` through the Supabase **Management API** (`/v1/projects/{ref}/database/query`), 5,000 rows per page, so **no database password is needed**.
- Output: one gzipped JSONL file, one line per row — `{"table": "messages", "row": {...}}` — plus a final `_manifest` line with the row count per table and the timestamp.
- Environment:
  - `SB_MGMT_TOKEN` (required) — Supabase personal access token with access to the project.
  - `SB_REF` (optional) — project ref, defaults to `wcydnnqmtbtouwcperwd`.
- Tables that do not exist yet are skipped with a warning, so it keeps working as the schema grows.

## restore.py — load a dump back

```bash
SB_MGMT_TOKEN=... python3 scripts/restore.py backup.jsonl.gz            # everything
SB_MGMT_TOKEN=... python3 scripts/restore.py backup.jsonl.gz messages   # one table
```

- Accepts the gzipped file directly (or a plain `.jsonl`).
- Inserts in foreign-key-safe order: `profiles → conversations → conversation_members → messages → message_receipts → message_reactions → bots → api_keys → push_subscriptions → fcm_tokens → invites → link_previews → ai_usage → bot_tests`.
- Every insert uses `on conflict do nothing`, so re-running is safe and never duplicates rows.
- **Not included:** `auth.users` (logins live in the auth schema). Restoring those needs a full `pg_dump` (paid Supabase plan) or recreating the accounts.

## Encryption (optional, for the GitHub copy)

```bash
openssl enc -aes-256-cbc -pbkdf2 -salt -in backup.jsonl.gz -out backup.jsonl.gz.enc -pass env:PASSPHRASE
openssl enc -d -aes-256-cbc -pbkdf2 -in backup.jsonl.gz.enc -out backup.jsonl.gz -pass env:PASSPHRASE
```

The passphrase is stored in the vault entry **«Ingaz Chat - DB backup passphrase»**.

## Where the daily copies go

1. **Google Drive** — folder «Ingaz Chat Backups» (id `1Lebgtf5rEJWz55XOe1_qUtEQCA_fLM4b`) on moustafashehata535@gmail.com, unencrypted `.jsonl.gz`, last 30 days.
2. **GitHub** — private repo `ingaz-virtual-office/ingaz-chat-backups`, `daily/backup-YYYYMMDD.jsonl.gz.enc` (encrypted), last 30 days.

Full restore walkthrough: see `RESTORE.md` in the repo root.
