// INGAZ Chat - instant email alert when a human writes to an agent account that is
// wired to an external agent (nour.bm / layla). Free path: Resend (onboarding@resend.dev
// can only send to the account owner's own address on the free plan).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const SB_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const HOOK_SECRET = Deno.env.get('AI_HOOK_SECRET') ?? '';
const RESEND_KEY = Deno.env.get('RESEND_API_KEY') ?? '';
const ALERT_TO = Deno.env.get('ALERT_TO') ?? 'moustafashehata535@gmail.com';
const FROM = Deno.env.get('ALERT_FROM') ?? 'INGAZ Chat <onboarding@resend.dev>';
const AGENT_ACCOUNTS = (Deno.env.get('ALERT_ACCOUNTS') ?? 'nour.bm,layla').split(',').map(s => s.trim()).filter(Boolean);

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });

function cairoTime(iso: string) {
  try {
    return new Intl.DateTimeFormat('ar-EG', { timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));
  } catch { return iso; }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  if (HOOK_SECRET && req.headers.get('x-hook-secret') !== HOOK_SECRET) return json({ error: 'forbidden' }, 403);
  let payload: any = {};
  try { payload = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
  const messageId = payload.message_id;
  if (!messageId) return json({ error: 'message_id required' }, 400);
  if (!RESEND_KEY) return json({ error: 'email provider not configured' }, 503);

  const sb = createClient(SB_URL, SERVICE_KEY, { auth: { persistSession: false } });
  const { data: msg } = await sb.from('messages').select('id,conversation_id,sender_id,body,kind,created_at').eq('id', messageId).maybeSingle();
  if (!msg) return json({ skipped: 'no message' });

  const { data: conv } = await sb.from('conversations').select('id,kind').eq('id', msg.conversation_id).maybeSingle();
  if (!conv || conv.kind !== 'dm') return json({ skipped: 'not a dm' });

  const { data: members } = await sb.from('conversation_members').select('user_id').eq('conversation_id', conv.id);
  const ids = (members ?? []).map((m: any) => m.user_id);
  const { data: profs } = await sb.from('profiles').select('id,username,display_name').in('id', ids);
  const byId = new Map((profs ?? []).map((p: any) => [p.id, p]));
  const sender: any = byId.get(msg.sender_id);
  const peer: any = (profs ?? []).find((p: any) => p.id !== msg.sender_id);
  if (!sender || !peer) return json({ skipped: 'profiles missing' });
  if (!AGENT_ACCOUNTS.includes(peer.username)) return json({ skipped: 'peer is not an agent account' });

  const { data: bot } = await sb.from('bots').select('username').eq('username', sender.username).maybeSingle();
  if (bot) return json({ skipped: 'sender is an agent account' });

  const bodyText = msg.kind === 'text' ? (msg.body || '') : (msg.kind === 'image' ? '[صورة]' : msg.kind === 'audio' ? '[رسالة صوتية]' : '[ملف]');
  const text = [
    `من: ${sender.display_name || sender.username} (@${sender.username})`,
    `إلى: ${peer.display_name || peer.username} (@${peer.username})`,
    `الوقت: ${cairoTime(msg.created_at)}`,
    '',
    bodyText,
    '',
    `— INGAZ Chat · ${msg.id}`,
  ].join('\n');

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: FROM,
      to: [ALERT_TO],
      subject: `INGAZ CHAT — ${peer.display_name || peer.username} (@${peer.username}) — رسالة جديدة`,
      text,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error('resend failed', res.status, JSON.stringify(data).slice(0, 300));
    return json({ ok: false, status: res.status, error: data }, 502);
  }
  return json({ ok: true, id: data?.id, to: ALERT_TO, peer: peer.username, sender: sender.username, message_id: msg.id });
});
