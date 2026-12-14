// Ingaz Chat - bridge API for an external agent (no browser).
// GET  /bridge/messages?since=<iso>  -> new messages FROM mostafa in the mostafa<->nour.bm DM
// POST /bridge/reply {body}          -> send a message AS nour.bm into that DM
// Auth: Authorization: Bearer <BRIDGE_TOKEN> (Edge Function secret, never in code)
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const SB_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const TOKEN = Deno.env.get('BRIDGE_TOKEN') ?? '';
const OWNER = 'mostafa';
const AGENT_USER = 'nour.bm';
const MAX_BODY = 4000;
const MAX_ROWS = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });

function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

Deno.serve(async (req) => {
  const auth = req.headers.get('authorization') ?? '';
  const given = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  if (!given) return json({ error: 'unauthorized' }, 401);

  const url = new URL(req.url);
  const path = (url.pathname.replace(/^.*\/bridge/, '') || '/').replace(/\/+$/, '') || '/';

  const sb = createClient(SB_URL, SERVICE_KEY, { auth: { persistSession: false } });
  const idOf = async (u: string) =>
    (await sb.from('profiles').select('id').eq('username', u).maybeSingle()).data?.id;
  const ownerId = await idOf(OWNER);
  const agentId = await idOf(AGENT_USER);
  if (!ownerId || !agentId) return json({ error: 'users missing' }, 500);

  // auth: legacy bridge token (if still configured) OR a real session JWT for the agent account
  let authorized = Boolean(TOKEN) && same(given, TOKEN);
  if (!authorized) {
    const { data, error } = await sb.auth.getUser(given);
    if (!error && data?.user?.id === agentId) authorized = true;
  }
  if (!authorized) return json({ error: 'unauthorized' }, 401);
  const conv = (await sb.rpc('create_dm_service', { p_user_a: ownerId, p_user_b: agentId })).data;
  if (!conv) return json({ error: 'conversation missing' }, 500);

  if (req.method === 'GET' && path === '/messages') {
    const sinceRaw = url.searchParams.get('since');
    let since = '';
    if (sinceRaw) {
      const d = new Date(sinceRaw);
      if (isNaN(d.getTime())) return json({ error: 'bad since (use ISO 8601)' }, 400);
      since = d.toISOString();
    }
    const afterId = (url.searchParams.get('after_id') ?? '').trim();
    if (afterId) {
      if (!UUID_RE.test(afterId)) return json({ error: 'bad after_id (uuid)' }, 400);
      const { data: anchor } = await sb.from('messages')
        .select('id,created_at,conversation_id').eq('id', afterId).maybeSingle();
      if (!anchor || anchor.conversation_id !== conv) return json({ error: 'unknown after_id' }, 400);
      if (!since || new Date(anchor.created_at) > new Date(since)) since = anchor.created_at;
    }
    let q = sb.from('messages')
      .select('id,created_at,body,kind')
      .eq('conversation_id', conv)
      .eq('sender_id', ownerId)
      .order('created_at', { ascending: true })
      .limit(MAX_ROWS);
    if (since) q = q.gt('created_at', since);
    const { data, error } = await q;
    if (error) return json({ error: error.message }, 500);
    const rows = data ?? [];
    return json({
      ok: true,
      conversation_id: conv,
      count: rows.length,
      after_id: rows.length ? rows[rows.length - 1].id : (afterId || null),
      messages: rows.map((m: any) => ({ id: m.id, ts: m.created_at, body: m.body ?? '' })),
    });
  }

  if (req.method === 'POST' && path === '/reply') {
    let payload: any = {};
    try { payload = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
    const body = String(payload.body ?? payload.text ?? '').trim();
    if (!body) return json({ error: 'body required' }, 400);
    if (body.length > MAX_BODY) return json({ error: `body too long (max ${MAX_BODY})` }, 400);
    const { data, error } = await sb.from('messages')
      .insert({ conversation_id: conv, sender_id: agentId, kind: 'text', body })
      .select('id,created_at').single();
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true, id: data.id, ts: data.created_at, from: AGENT_USER, conversation_id: conv });
  }

  return json({ error: 'not found' }, 404);
});
