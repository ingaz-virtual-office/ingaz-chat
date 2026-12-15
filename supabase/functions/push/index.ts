// INGAZ Chat — background notifications.
//   1) Web Push (VAPID) for the browser / installed PWA — no third-party account, no cost.
//   2) ntfy.sh for the Android APK — no Firebase project, no Google account, no card.
// Both legs are optional: whichever is configured runs, and one failing never blocks the other.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import webpush from 'npm:web-push@3.6.7';

const SB_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const HOOK_SECRET = Deno.env.get('AI_HOOK_SECRET') ?? '';
const VAPID_PRIVATE = Deno.env.get('VAPID_PRIVATE') ?? '';
const VAPID_PUBLIC = Deno.env.get('VAPID_PUBLIC') ?? '';
const VAPID_SUBJECT = Deno.env.get('VAPID_SUBJECT') ?? 'mailto:noreply@example.com';
const NTFY_BASE = (Deno.env.get('NTFY_BASE') ?? 'https://ntfy.sh').replace(/\/+$/, '');

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  if (HOOK_SECRET && req.headers.get('x-hook-secret') !== HOOK_SECRET) return json({ error: 'forbidden' }, 403);
  let payload: any = {};
  try { payload = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
  const messageId = payload.message_id;
  if (!messageId) return json({ error: 'message_id required' }, 400);

  const sb = createClient(SB_URL, SERVICE_KEY, { auth: { persistSession: false } });

  const { data: msg } = await sb.from('messages').select('id,conversation_id,sender_id,body,kind').eq('id', messageId).maybeSingle();
  if (!msg) return json({ skipped: 'no message' });
  const { data: members } = await sb.from('conversation_members').select('user_id').eq('conversation_id', msg.conversation_id);
  const targets = (members ?? []).map((m: any) => m.user_id).filter((id: string) => id !== msg.sender_id);
  if (!targets.length) return json({ skipped: 'no recipients' });

  const { data: profs } = await sb.from('profiles').select('id,username,display_name').in('id', [msg.sender_id, ...targets]);
  const byId = new Map((profs ?? []).map((p: any) => [p.id, p]));
  const sender: any = byId.get(msg.sender_id);
  const senderName = sender ? (sender.display_name || sender.username) : 'رسالة جديدة';
  const bodyText = msg.kind === 'text' ? (msg.body || '').slice(0, 140)
    : msg.kind === 'image' ? '📷 صورة' : msg.kind === 'audio' ? '🎙 رسالة صوتية' : '📄 ملف';

  /* ---------- 1) Web Push ---------- */
  let webResults: any[] = [];
  let webRemoved = 0;
  if (VAPID_PRIVATE && VAPID_PUBLIC) {
    webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC, VAPID_PRIVATE);
    const { data: subs } = await sb.from('push_subscriptions').select('id,endpoint,p256dh,auth,user_id').in('user_id', targets);
    const dead: string[] = [];
    for (const s of subs ?? []) {
      const peer: any = byId.get(s.user_id);
      const payloadObj = {
        title: senderName,
        body: bodyText,
        conv: msg.conversation_id,
        mid: msg.id,
        peer: peer?.username ?? '',
        tag: 'ingaz-' + msg.conversation_id,
      };
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify(payloadObj),
          { TTL: 3600 },
        );
        webResults.push({ user: peer?.username, ok: true });
      } catch (e: any) {
        const code = e?.statusCode ?? 0;
        webResults.push({ user: peer?.username, ok: false, status: code });
        if (code === 404 || code === 410) dead.push(s.id);
      }
    }
    if (dead.length) await sb.from('push_subscriptions').delete().in('id', dead);
    webRemoved = dead.length;
  }

  /* ---------- 2) ntfy.sh (Android APK) ---------- */
  // Privacy: the notification carries no message content and no preview — only who wrote.
  // Nothing of the conversation is ever sent to the third-party relay.
  const ntfyResults: any[] = [];
  try {
    const { data: topics } = await sb.from('ntfy_topics').select('user_id,topic').in('user_id', targets);
    for (const t of topics ?? []) {
      const peer: any = byId.get(t.user_id);
      try {
        const res = await fetch(NTFY_BASE + '/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            topic: t.topic,
            title: 'رسالة جديدة من ' + senderName,
            message: '',
            priority: 4,
            tags: ['speech_balloon'],
            cache: 'no', // the public server must not keep anything
            click: 'https://ingaz-virtual-office.github.io/ingaz-chat/',
          }),
        });
        const ok = res.ok;
        if (!ok) await res.text();
        ntfyResults.push({ user: peer?.username, ok, status: res.status });
      } catch (e: any) {
        ntfyResults.push({ user: peer?.username, ok: false, error: String(e).slice(0, 120) });
      }
    }
  } catch (e: any) {
    ntfyResults.push({ ok: false, error: String(e).slice(0, 120) });
  }

  const webSent = webResults.filter(r => r.ok).length;
  const ntfySent = ntfyResults.filter(r => r.ok).length;
  return json({
    ok: true,
    web: { configured: !!(VAPID_PRIVATE && VAPID_PUBLIC), sent: webSent, results: webResults, removed: webRemoved },
    ntfy: { sent: ntfySent, results: ntfyResults },
  });
});
