# استرجاع نسخة احتياطية — INGAZ Chat

النسخ بتتعمل تلقائيًا كل يوم **03:00 UTC (05:00 القاهرة)** بطريقتين:

1. **GitHub** — ملف مشفّر (AES-256) في الـartifact `db-backup-<run_id>` (محفوظ 30 يوم) + نسخة في الريبو الخاص
   `ingaz-virtual-office/ingaz-chat-backups/daily/backup-YYYYMMDD.jsonl.gz.enc` (آخر 30 يوم).
2. **Google Drive** — فولدر «Ingaz Chat Backups» على حساب moustafashehata535@gmail.com، نفس الملف **المشفّر** باسم `ingaz-chat-backup-YYYYMMDD.jsonl.gz.enc`. الرفع بيتم يوميًا بخطوة منفصلة بعد النسخ: `scripts/fetch_latest_backup.sh` بتجيب أحدث ملف مشفّر من الريبو الخاص، وبعدها يترفع على درايف.
   - ملاحظة أمنية: النسخ القديمة اللي على درايف (14 ديسمبر) كانت **غير مشفّرة** باسم `ingaz-backup-YYYYMMDD.jsonl.gz` — الأفضل تتحذف من درايف وتسيب المشفّر بس.

> **الفحص الأسبوعي** (workflow `restore-check`، السبت 06:00 UTC) اسمه الصح **فك تشفير وقراءة**: بيفك تشفير أحدث نسخة، يتأكد إن gzip سليم، ويقارن عدد صفوف كل جدول بالداتابيز الحالية. **ده مش استرجاع** — الاسترجاع الحقيقي هو الخطوات اللي تحت (إعادة البيانات فعليًا).

المحتوى: ملف gzip فيه سطر JSON لكل صف: `{"table": "messages", "row": {...}}`، وآخر سطر `_manifest` فيه عدد صفوف كل جدول ووقت النسخ.

## الخطوة اليومية لدرايف (بعد النسخ اليومي)

الفولدر على درايف: `Ingaz Chat Backups` — ID: `1Lebgtf5rEJWz55XOe1_qUtEQCA_fLM4b`

```bash
# 1) أحدث ملف مشفّر من الريبو الخاص (التوكن من الخزنة: «Ingaz Chat - GitHub token (repo + backups push)»)
GH_TOKEN=... bash scripts/fetch_latest_backup.sh        # -> /downloads/backups/backup-YYYYMMDD.jsonl.gz.enc

# 2) لو النهاردة اترفع قبل كده، خلص (مفيش داعي لتكرار)
#    tools google-drive search --query "name = 'ingaz-chat-backup-YYYYMMDD.jsonl.gz.enc' and trashed = false"

# 3) ارفع النسخة المشفّرة
#    tools google-drive upload --file-path /downloads/backups/backup-YYYYMMDD.jsonl.gz.enc \
#      --name ingaz-chat-backup-YYYYMMDD.jsonl.gz.enc --mime-type application/octet-stream \
#      --parent-id 1Lebgtf5rEJWz55XOe1_qUtEQCA_fLM4b
```

ليه الخطوة دي مش جوه GitHub Actions: Drive API محتاج OAuth2 (service account key أو refresh token)، والاتنين بيتعملوا من داخل حساب جوجل — وده مش متاح من غير تسجيل دخول مرة واحدة للحساب. الحل الحالي: وكيل يومي بينفّذ التلات خطوات دي (بدون أي مفتاح جوجل).

## استرجاع من GitHub (نسخة مشفّرة)

```bash
# 1) نزّل الملف من الـartifact أو من الريبو الخاص
gh run download <run_id> -n db-backup-<run_id> -R ingaz-virtual-office/ingaz-chat
#    أو
git clone https://github.com/ingaz-virtual-office/ingaz-chat-backups && ls daily/

# 2) فك التشفير (الباسفريز في الخزنة: «Ingaz Chat - DB backup passphrase»)
openssl enc -d -aes-256-cbc -pbkdf2 -in backup-YYYYMMDD.jsonl.gz.enc -out backup.jsonl.gz -pass env:PASSPHRASE

# 3) فك الضغط
gunzip -k backup.jsonl.gz     # -> backup.jsonl
```

## استرجاع من Google Drive

نزّل `ingaz-chat-backup-YYYYMMDD.jsonl.gz.enc` من الفولدر، وبعدها نفس خطوات فك التشفير وفك الضغط اللي فوق (الباسفريز في الخزنة):
```bash
openssl enc -d -aes-256-cbc -pbkdf2 -in ingaz-chat-backup-YYYYMMDD.jsonl.gz.enc -out backup.jsonl.gz -pass env:PASSPHRASE
gunzip -k backup.jsonl.gz
```

## إعادة البيانات لقاعدة البيانات

البيانات بترجع عبر الـManagement API (service token) جدول جدول، بالترتيب ده (عشان المفاتيح الأجنبية):

`profiles → conversations → conversation_members → messages → message_receipts → message_reactions → bots → api_keys → push_subscriptions → fcm_tokens → invites → link_previews → ai_usage → bot_tests`

سكربت جاهز:
```bash
SB_MGMT_TOKEN=... python3 scripts/restore.py backup.jsonl          # يستعيد كل حاجة
SB_MGMT_TOKEN=... python3 scripts/restore.py backup.jsonl messages # يستعيد جدول واحد
```
السكربت بيبني `insert ... on conflict do nothing` لكل صف، فإعادة التشغيل آمنة ومش بتعمل تكرار.

> ملاحظة: الحسابات نفسها (auth.users) مش بتتحفظ في النسخة دي لأنها في مخطط auth. لو محتاج ترجع المستخدمين كمان، بيتعملوا من جديد من ملف `schema.sql` + إعادة إنشاء الحسابات، أو من نسخة `pg_dump` كاملة (خطة مدفوعة في Supabase).
