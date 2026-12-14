# Ingaz Chat - pilot

نسخة أولى قابلة للتجربة من تطبيق المراسلة. Build: 0.1.0+1

- Frontend: static PWA (vanilla JS + supabase-js), RTL Arabic.
- Backend: Supabase project `ingaz-chat` (free plan): Auth (username/password, synthetic
  addresses derived from usernames, no phone numbers), Postgres + RLS, Realtime, Storage.
- Encryption: TLS in transit, RLS row isolation at rest. No end-to-end encryption in this build.
- Hosting: GitHub Pages (static).

## Files
- `index.html`, `app.css`, `app.js`, `config.js`, `sw.js`, `manifest.webmanifest`
- `vendor/supabase.js`: supabase-js UMD bundle
- `schema.sql`: full database schema (tables, RLS policies, RPCs, storage policies, realtime)

## Two accounts on one device (testing)
Open the app with `?tab=1` in one browser tab and `?tab=2` in another; each tab keeps its own
session (sessionStorage) so you can chat between two accounts side by side.
