// INGAZ Chat - agent API authenticated with a per-user API key (hash stored only).
// GET  /api/messages?after_id=<uuid>&since=<iso>  -> new messages FROM mostafa to the key owner
// POST /api/reply {body}                          -> send a message as the key owner
// GET  /api/state?key=<k>                         -> one state row of the key owner ({ok,key,value})
// GET  /api/state                                 -> all state rows of the key owner
// POST /api/state {key, value}                    -> upsert one state row (jsonb value)
// Header: Authorization: Bearer ingaz_...   (or x-api-key)
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const SB_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const OWNER = 'mostafa';
const MAX_BODY = 4000;
const MAX_ROWS = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-api-key, content-type',
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json', ...CORS } });

async function sha256hex(t: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const url = new URL(req.url);
  const path = (url.pathname.replace(/^.*\/api/, '') || '/').replace(/\/+$/, '') || '/';

  const auth = req.headers.get('authorization') ?? '';
  const raw = (auth.toLowerCase().startsWith('bearer ') ? auth.slice(7) : (req.headers.get('x-api-key') ?? '')).trim();
  if (!raw) return json({ error: 'missing api key' }, 401);

  const sb = createClient(SB_URL, SERVICE_KEY, { auth: { persistSession: false } });
  const keyHash = await sha256hex(raw);
  const { data: row } = await sb.from('api_keys')
    .select('id,user_id,revoked_at').eq('key_hash', keyHash).maybeSingle();
  if (!row || row.revoked_at) return json({ error: 'invalid or revoked api key' }, 401);

  const { data: me } = await sb.from('profiles').select('id,username,display_name').eq('id', row.user_id).maybeSingle();
  const { data: owner } = await sb.from('profiles').select('id,username').eq('username', OWNER).maybeSingle();
  if (!me || !owner) return json({ error: 'account not found' }, 401);
  if (me.id === owner.id) return json({ error: 'keys are for agent accounts, not the owner' }, 403);

  // ---- agent state: persistent key/value rows scoped to the key owner ----
  if (path === '/state') {
    await sb.from('api_keys').update({ last_used_at: new Date().toISOString() }).eq('id', row.id);
    const askedUser = (url.searchParams.get('user_id') ?? '').trim();
    if (askedUser && askedUser !== me.id) {
      return json({ error: 'this api key does not own that state' }, 401);
    }
    if (req.method === 'GET') {
      const key = (url.searchParams.get('key') ?? '').trim();
      if (key) {
        if (key.length > 200) return json({ error: 'key too long (max 200)' }, 400);
        const { data, error } = await sb.from('agent_state')
          .select('key,value,updated_at').eq('user_id', me.id).eq('key', key).maybeSingle();
        if (error) return json({ error: error.message }, 500);
        return json({ ok: true, key, value: data ? data.value : null, updated_at: data?.updated_at ?? null });
      }
      const { data, error } = await sb.from('agent_state')
        .select('key,value,updated_at').eq('user_id', me.id).order('key');
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true, account: me.username, count: data?.length ?? 0, rows: data ?? [] });
    }
    if (req.method === 'POST') {
      let payload: any = {};
      try { payload = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
      const bodyUser = String(payload.user_id ?? '').trim();
      if (bodyUser && bodyUser !== me.id) {
        return json({ error: 'this api key does not own that state' }, 401);
      }
      const key = String(payload.key ?? '').trim();
      if (!key) return json({ error: 'key required' }, 400);
      if (key.length > 200) return json({ error: 'key too long (max 200)' }, 400);
      if (!('value' in payload)) return json({ error: 'value required' }, 400);
      const value = payload.value ?? null;
      if (JSON.stringify(value).length > 100000) return json({ error: 'value too large (max 100KB)' }, 400);
      const { data, error } = await sb.from('agent_state')
        .upsert({ user_id: me.id, key, value, updated_at: new Date().toISOString() }, { onConflict: 'user_id,key' })
        .select('key,value,updated_at').single();
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true, account: me.username, key: data.key, value: data.value, updated_at: data.updated_at });
    }
    return json({ error: 'method not allowed' }, 405);
  }

  const conv = (await sb.rpc('create_dm_service', { p_user_a: owner.id, p_user_b: me.id })).data;
  if (!conv) return json({ error: 'conversation missing' }, 500);

  // touch last_used_at (best effort)
  await sb.from('api_keys').update({ last_used_at: new Date().toISOString() }).eq('id', row.id);

  if (req.method === 'GET' && path === '/messages') {
    let since = '';
    const sinceRaw = url.searchParams.get('since');
    if (sinceRaw) {
      const d = new Date(sinceRaw);
      if (isNaN(d.getTime())) return json({ error: 'bad since (use ISO 8601)' }, 400);
      since = d.toISOString();
    }
    const afterId = (url.searchParams.get('after_id') ?? '').trim();
    if (afterId) {
      if (!UUID_RE.test(afterId)) return json({ error: 'bad after_id (uuid)' }, 400);
      const { data: anchor } = await sb.from('messages').select('id,created_at,conversation_id').eq('id', afterId).maybeSingle();
      if (!anchor || anchor.conversation_id !== conv) return json({ error: 'unknown after_id' }, 400);
      if (!since || new Date(anchor.created_at) > new Date(since)) since = anchor.created_at;
    }
    // optional long-poll: ?wait=<seconds up to 25> returns as soon as a new message exists
    const waitSec = Math.min(Math.max(parseInt(url.searchParams.get('wait') ?? '0', 10) || 0, 0), 25);
    const deadline = Date.now() + waitSec * 1000;
    let rows: any[] = [];
    while (true) {
      let q = sb.from('messages').select('id,created_at,body')
        .eq('conversation_id', conv).eq('sender_id', owner.id)
        .order('created_at', { ascending: true }).limit(MAX_ROWS);
      if (since) q = q.gt('created_at', since);
      const { data, error } = await q;
      if (error) return json({ error: error.message }, 500);
      rows = data ?? [];
      if (rows.length || Date.now() >= deadline) break;
      await new Promise(r => setTimeout(r, 1500));
    }
    return json({
      ok: true,
      account: me.username,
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
      .insert({ conversation_id: conv, sender_id: me.id, kind: 'text', body })
      .select('id,created_at').single();
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true, id: data.id, ts: data.created_at, from: me.username, conversation_id: conv });
  }

  return json({ error: 'not found' }, 404);
});
