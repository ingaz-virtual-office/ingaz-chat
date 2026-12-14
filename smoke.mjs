import { createClient } from '@supabase/supabase-js';
import fs from 'node:fs';
const cfg = fs.readFileSync('/home/sandbox/chat-app/config.js','utf8');
const url = cfg.match(/url:'([^']+)'/)[1];
const anon = cfg.match(/anonKey:'([^']+)'/)[1];
const svc = fs.readFileSync('/tmp/svc_key','utf8').trim();
const mk = () => createClient(url, anon, { auth: { persistSession:false, autoRefreshToken:false } });
const A = mk(), B = mk(), N = mk();
const log = (...a) => console.log(...a);
const suffix = Date.now().toString(36);
const ua = 'smoke_a_' + suffix, ub = 'smoke_b_' + suffix;

let r = await A.auth.signUp({ email: ua+'@ingazchat.app', password: 'Test123456!', options: { data: { username: ua, display_name: 'Smoke A' } } });
log('signupA', r.error?.message || 'ok', !!r.data.session);
r = await B.auth.signUp({ email: ub+'@ingazchat.app', password: 'Test123456!', options: { data: { username: ub, display_name: 'Smoke B' } } });
log('signupB', r.error?.message || 'ok', !!r.data.session);

const { data: pa } = await A.from('profiles').select('*').eq('username', ua).maybeSingle();
log('profileA trigger', !!pa, pa?.display_name);
const { data: av } = await A.rpc('username_available', { p_username: ua });
log('username_available(existing) =', av);

const { data: convId, error: e1 } = await A.rpc('create_dm', { p_username: ub });
log('create_dm', e1?.message || convId);
const { data: conv2 } = await A.rpc('create_dm', { p_username: ub });
log('create_dm idempotent', conv2 === convId);

const { data: msg, error: e2 } = await A.from('messages').insert({ conversation_id: convId, sender_id: (await A.auth.getUser()).data.user.id, kind:'text', body:'أهلاً من A' }).select().single();
log('insert msg', e2?.message || msg.id);

const { data: seenByB } = await B.from('messages').select('*').eq('conversation_id', convId);
log('B sees messages', seenByB?.length);
const { error: e3 } = await B.rpc('mark_delivered', { p_conv: convId });
const { error: e4 } = await B.rpc('mark_read', { p_conv: convId });
log('B mark delivered/read', e3?.message || 'ok', e4?.message || 'ok');
const { data: rec } = await A.from('message_receipts').select('*').eq('message_id', msg.id);
log('A sees receipt', JSON.stringify(rec?.map(x=>({d:!!x.delivered_at,r:!!x.read_at}))));

// RLS: unauthenticated must see nothing
const { data: anonMsgs } = await N.from('messages').select('*');
log('anon sees messages', anonMsgs?.length);
const { data: anonConvs } = await N.rpc('list_conversations');
log('anon list_conversations', JSON.stringify(anonConvs));

// outsider RLS: third user must not read the DM
const C = mk();
const uc = 'smoke_c_' + suffix;
await C.auth.signUp({ email: uc+'@ingazchat.app', password:'Test123456!', options:{ data:{ username: uc, display_name:'Smoke C' } } });
const { data: cMsgs } = await C.from('messages').select('*').eq('conversation_id', convId);
log('outsider sees messages', cMsgs?.length);
const { error: cSendErr } = await C.from('messages').insert({ conversation_id: convId, sender_id: (await C.auth.getUser()).data.user.id, kind:'text', body:'intrude' });
log('outsider insert blocked', !!cSendErr);

// storage
const up = await A.storage.from('chat-media').upload(`${convId}/${Date.now()}.txt`, new Blob(['hello'],{type:'text/plain'}), { contentType:'text/plain' });
log('upload', up.error?.message || 'ok');
const sign = await B.storage.from('chat-media').createSignedUrl(up.data?.path, 600);
log('B signed url', sign.error?.message || !!sign.data?.signedUrl);
const signOut = await C.storage.from('chat-media').createSignedUrl(up.data?.path, 600);
log('outsider signed url', signOut.error?.message || !!signOut.data?.signedUrl);

// list conversations shape
const { data: lc } = await A.rpc('list_conversations');
log('list_conversations A', JSON.stringify(lc?.map(c=>({kind:c.kind, unread:c.unread, peer:c.peer_username, last:c.last_body}))));

// cleanup
const admin = createClient(url, svc, { auth: { persistSession:false } });
const ids = [(await A.auth.getUser()).data.user.id, (await B.auth.getUser()).data.user.id, (await C.auth.getUser()).data.user.id];
for (const id of ids) { const d = await admin.auth.admin.deleteUser(id); log('deleted', id.slice(0,8), d.error?.message || 'ok'); }
