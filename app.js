/* إنجاز شات — 0.1.0+1
   PWA messaging client on Supabase (auth + postgres + realtime + storage).
   Username/password sign-in, no phone number. RTL Arabic UI. */
(() => {
'use strict';

const CFG = window.INGAZ_CONFIG || {};
const VERSION = CFG.version || 'dev';
const NATIVE = !!(window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform());
const pushPlugin = () => (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.IngazPush) || null;
const params = new URLSearchParams(location.search);
const multiTab = params.has('tab');                 // ?tab=1 → per-tab session (testing two accounts on one device)
const authStorage = multiTab ? window.sessionStorage : window.localStorage;
const DOMAIN = '@ingazchat.app';

const sb = window.supabase.createClient(CFG.url, CFG.anonKey, {
  auth: { storage: authStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'ingaz-chat-auth' }
});

const state = {
  me: null, convs: [], active: null, messages: [], receipts: {},
  members: [], signed: {}, channel: null, rec: null, recTimer: null, booted: false,
  reactions: {}, replyTo: null, typing: {}, typeChannel: null, lastTypingSent: 0,
  push: { ok: false, detail: '' }
};

/* ---------- tiny DOM helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return n;
};
const clear = (n) => { while (n.firstChild) n.removeChild(n.firstChild); };

/* ---------- formatting ---------- */
const timeFmt = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { day: 'numeric', month: 'long', year: 'numeric' });
const weekdayFmt = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long' });

function fmtTime(iso) { try { return timeFmt.format(new Date(iso)); } catch { return ''; } }
function dayKey(iso) { const d = new Date(iso); return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate(); }
function fmtDay(iso) {
  const d = new Date(iso), now = new Date();
  const y = new Date(now.getTime() - 86400000);
  if (dayKey(iso) === dayKey(now)) return 'اليوم';
  if (dayKey(iso) === dayKey(y)) return 'أمس';
  if (now.getFullYear() === d.getFullYear()) return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { day: 'numeric', month: 'long' }).format(d);
  return dayFmt.format(d);
}
function fmtShort(iso) {
  if (!iso) return '';
  const d = new Date(iso), now = new Date();
  if (dayKey(iso) === dayKey(now)) return fmtTime(iso);
  if (dayKey(iso) === dayKey(new Date(now.getTime() - 86400000))) return 'أمس';
  return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { day: 'numeric', month: 'numeric' }).format(d);
}
function fmtSize(b) {
  if (!b && b !== 0) return '';
  if (b < 1024) return b + ' بايت';
  if (b < 1048576) return (b / 1024).toFixed(0) + ' كيلو';
  return (b / 1048576).toFixed(1) + ' ميجا';
}
const COLORS = ['#0F7B6C', '#B4622A', '#3E5C9A', '#7A4B9A', '#A33B4B', '#2C7A4B', '#8A6A1F', '#2F6E7E'];
function colorFor(seed) {
  let s = 0; for (const ch of String(seed || 'x')) s = (s * 31 + ch.charCodeAt(0)) % 9973;
  return COLORS[s % COLORS.length];
}
function initials(name) { const t = String(name || '?').trim(); return t ? t[0].toUpperCase() : '?'; }

/* ---------- toast / modal ---------- */
function toast(msg, isErr) {
  const t = el('div', { class: 'toast' + (isErr ? ' err' : ''), text: msg });
  $('#toast-wrap').append(t);
  setTimeout(() => t.remove(), isErr ? 5200 : 3000);
}
function openModal(node) {
  const box = $('#modal-box'); clear(box); box.append(node);
  $('#modal-root').classList.remove('hidden');
}
function closeModal() { $('#modal-root').classList.add('hidden'); }
$('#modal-root').addEventListener('click', (e) => { if (e.target.id === 'modal-root') closeModal(); });

/* ---------- auth screen ---------- */
$('#version-auth').textContent = 'v' + VERSION;

$('#tab-login').addEventListener('click', () => switchTab('login'));
$('#tab-signup').addEventListener('click', () => switchTab('signup'));
function switchTab(which) {
  $('#tab-login').classList.toggle('active', which === 'login');
  $('#tab-signup').classList.toggle('active', which === 'signup');
  $('#form-login').classList.toggle('hidden', which !== 'login');
  $('#form-signup').classList.toggle('hidden', which !== 'signup');
  $('#login-error').textContent = ''; $('#signup-error').textContent = '';
}

function mapAuthError(err) {
  const m = (err && (err.message || err.error_description || err.msg)) || 'حصل خطأ';
  if (/invalid login credentials/i.test(m)) return 'اسم المستخدم أو الباسورد غلط';
  if (/already registered|already exists/i.test(m)) return 'اسم المستخدم ده محجوز، جرّب اسم تاني';
  if (/password should be at least/i.test(m)) return 'الباسورد قصير — 6 حروف على الأقل';
  if (/email.*invalid/i.test(m)) return 'اسم المستخدم مش مقبول، استخدم حروف إنجليزي وأرقام';
  if (/rate limit|too many/i.test(m)) return 'محاولات كتير — استنى دقيقة وجرّب تاني';
  return m;
}

$('#form-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#btn-login'), err = $('#login-error');
  err.textContent = '';
  const uname = $('#login-username').value.trim().toLowerCase();
  const pw = $('#login-password').value;
  if (!uname || !pw) { err.textContent = 'اكتب اسم المستخدم والباسورد'; return; }
  btn.disabled = true; btn.textContent = 'بيدخل…';
  try {
    const { error } = await sb.auth.signInWithPassword({ email: uname + DOMAIN, password: pw });
    if (error) { err.textContent = mapAuthError(error); return; }
    $('#login-password').value = '';
    await afterLogin();
  } finally { btn.disabled = false; btn.textContent = 'دخول'; }
});

$('#form-signup').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#btn-signup'), err = $('#signup-error');
  err.textContent = '';
  const uname = $('#su-username').value.trim().toLowerCase();
  const name = $('#su-name').value.trim();
  const pw = $('#su-password').value;
  const mail = $('#su-email').value.trim();
  if (!/^[a-z0-9][a-z0-9._]{2,19}$/.test(uname)) { err.textContent = 'اسم المستخدم: 3 لـ 20 حرف إنجليزي/أرقام/نقطة، يبدأ بحرف أو رقم'; return; }
  if (pw.length < 6) { err.textContent = 'الباسورد 6 حروف على الأقل'; return; }
  if (mail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) { err.textContent = 'الإيميل شكله غلط'; return; }
  btn.disabled = true; btn.textContent = 'بيعمل الحساب…';
  try {
    const { data: avail, error: aerr } = await sb.rpc('username_available', { p_username: uname });
    if (aerr) { err.textContent = mapAuthError(aerr); return; }
    if (avail === false) { err.textContent = 'اسم المستخدم ده محجوز، جرّب اسم تاني'; return; }
    const { data, error } = await sb.auth.signUp({
      email: uname + DOMAIN, password: pw,
      options: { data: { username: uname, display_name: name || uname, recovery_email: mail || null } }
    });
    if (error) { err.textContent = mapAuthError(error); return; }
    if (!data.session) { err.textContent = 'الحساب اتعمل بس محتاج تأكيد — كلّم الدعم'; return; }
    $('#su-password').value = '';
    await afterLogin();
    await openConvFromUrl();
    toast('أهلاً ' + (name || uname) + ' 👋');
  } finally { btn.disabled = false; btn.textContent = 'إنشاء الحساب'; }
});

/* ---------- session boot ---------- */
async function afterLogin() {
  const { data: { user } } = await sb.auth.getUser();
  if (!user) { showAuth(); return; }
  let { data: prof } = await sb.from('profiles').select('*').eq('id', user.id).maybeSingle();
  if (!prof) {
    const uname = (user.email || '').split('@')[0];
    const meta = user.user_metadata || {};
    const ins = await sb.from('profiles').insert({
      id: user.id, username: uname, display_name: meta.display_name || uname, recovery_email: meta.recovery_email || null
    }).select().single();
    prof = ins.data;
  }
  state.me = prof || { id: user.id, username: (user.email || '').split('@')[0], display_name: (user.email || '').split('@')[0] };
  try { localStorage.setItem('ingaz-seen-user', state.me.username || '1'); } catch (e) {}
  showApp();
  await refreshConversations();
  subscribeRealtime();
  if (!state.booted) { state.booted = true; askNotifications(); startPresence(); }
  setTimeout(() => { NATIVE ? ensureNativePush() : ensurePush(); }, 1500);
}

function showAuth(msg) {
  $('#screen-app').classList.add('hidden');
  $('#screen-auth').classList.remove('hidden');
  document.title = 'إنجاز شات';
  const err = $('#login-error');
  if (err) err.textContent = msg || '';
}
function showApp() {
  $('#screen-auth').classList.add('hidden');
  $('#screen-app').classList.remove('hidden');
  const a = $('#me-avatar');
  if (state.me.avatar_url) {
    a.textContent = '';
    a.style.background = colorFor(state.me.username) + ' center/cover no-repeat';
    a.style.backgroundImage = 'url(' + state.me.avatar_url + ')';
    a.style.backgroundSize = 'cover';
    a.style.backgroundPosition = 'center';
  } else {
    a.style.backgroundImage = '';
    a.textContent = initials(state.me.display_name || state.me.username);
    a.style.background = colorFor(state.me.username);
  }
  $('#me-name').textContent = state.me.display_name || state.me.username;
  $('#me-username').textContent = '@' + state.me.username;
}

/* ---------- conversations list ---------- */
async function refreshConversations() {
  const { data, error } = await sb.rpc('list_conversations', { p_include_archived: !!state.showArchived });
  if (error) { console.warn('list_conversations', error); return; }
  state.convs = data || [];
  renderConversations();
  updateTitle();
}

function convDefaultLabel(c) {
  if (c.kind === 'group') return c.title || 'جروب';
  return c.peer_name || c.peer_username || 'محادثة';
}
function convLabel(c) {
  const custom = (c.custom_title || '').trim();
  return custom || convDefaultLabel(c);
}
function convSub(c) {
  if (c.kind === 'group') return (c.member_count || 0) + ' أعضاء';
  return '@' + (c.peer_username || '');
}
function previewText(c) {
  if (!c.last_kind) return 'لسه مفيش رسائل';
  if (c.last_kind === 'image') return '📷 صورة';
  if (c.last_kind === 'audio') return '🎙 رسالة صوتية';
  if (c.last_kind === 'file') return '📎 ملف';
  return c.last_body || '';
}

function renderConversations() {
  const q = ($('#conv-search').value || '').trim().toLowerCase();
  const list = $('#conv-list'); clear(list);
  const items = state.convs.filter(c => !q || convLabel(c).toLowerCase().includes(q) || convSub(c).toLowerCase().includes(q));
  $('#conv-empty').classList.toggle('hidden', items.length > 0);
  for (const c of items) {
    const active = state.active && state.active.id === c.id;
    const avStyle = c.peer_avatar
      ? 'background:url(' + c.peer_avatar + ') center/cover'
      : 'background:' + colorFor(c.id);
    const avatar = el('button', { class: 'avatar', type: 'button', style: avStyle },
      c.peer_avatar ? '' : (c.kind === 'group' ? '👥' : initials(convLabel(c))));
    const top = el('div', { class: 'conv-top' },
      el('div', { class: 'conv-name', text: convLabel(c) }),
      el('div', { class: 'conv-time', text: fmtShort(c.last_message_at) }));
    const bottom = el('div', { class: 'conv-top' },
      el('div', { class: 'conv-preview', text: previewText(c) }),
      (Number(c.unread) > 0 && !active) ? el('div', { class: 'badge', text: String(c.unread) }) : null);
    const marks = el('div', { class: 'conv-marks' },
      c.pinned_at ? el('span', { text: '📌' }) : null,
      (c.muted_until && new Date(c.muted_until) > new Date()) ? el('span', { text: '🔕' }) : null);
    const li = el('li', { class: 'conv-item' + (active ? ' active' : ''), onclick: () => openConversation(c) },
      avatar, el('div', { class: 'conv-main' }, el('div', { class: 'conv-row' }, top, marks), bottom));
    let ct = null;
    li.addEventListener('touchstart', () => { ct = setTimeout(() => { ct = null; openConvSheet(c); }, 500); }, { passive: true });
    li.addEventListener('touchend', () => { if (ct) { clearTimeout(ct); ct = null; } });
    li.addEventListener('touchmove', () => { if (ct) { clearTimeout(ct); ct = null; } });
    li.addEventListener('contextmenu', (e) => { e.preventDefault(); openConvSheet(c); });
    list.append(li);
  }
}

$('#conv-search').addEventListener('input', renderConversations);

$('#btn-search-msgs').addEventListener('click', searchMessages);
$('#conv-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); searchMessages(); } });
$('#btn-search-clear').addEventListener('click', () => {
  $('#conv-search').value = '';
  $('#btn-search-clear').classList.add('hidden');
  renderConversations();
});

async function searchMessages() {
  const q = ($('#conv-search').value || '').trim();
  if (q.length < 2) { toast('اكتب حرفين على الأقل', true); return; }
  const { data, error } = await sb.rpc('search_messages', { p_query: q, p_limit: 40 });
  if (error) { toast(error.message, true); return; }
  const list = $('#conv-list'); clear(list);
  $('#btn-search-clear').classList.remove('hidden');
  $('#conv-empty').classList.add('hidden');
  if (!data || !data.length) { list.append(el('li', { class: 'empty', text: 'مفيش رسائل فيها «' + q + '»' })); return; }
  for (const r of data) {
    const label = r.peer_name || r.conv_title || 'محادثة';
    list.append(el('li', { class: 'sr-item', onclick: async () => {
      await refreshConversations();
      const conv = state.convs.find(c => c.id === r.conversation_id);
      if (!conv) return;
      await openConversation(conv);
      const node = document.querySelector('[data-mid="' + r.message_id + '"]');
      if (node) { node.scrollIntoView({ block: 'center' }); node.classList.add('hl'); setTimeout(() => node.classList.remove('hl'), 1600); }
    } },
      el('div', { class: 'sr-conv', text: label + ' · ' + (r.sender_name || '') }),
      el('div', { class: 'sr-body', text: String(r.body || '').slice(0, 120) }),
      el('div', { class: 'sr-time', text: fmtTime(r.created_at) })));
  }
}

$('#btn-archive-toggle').addEventListener('click', async () => {
  state.showArchived = !state.showArchived;
  $('#btn-archive-toggle').textContent = state.showArchived ? '🗄 إخفاء الأرشيف' : '🗄 عرض الأرشيف';
  await refreshConversations();
});

function updateTitle() {
  const total = state.convs.reduce((n, c) => n + (state.active && state.active.id === c.id ? 0 : Number(c.unread || 0)), 0);
  document.title = total > 0 ? `(${total}) إنجاز شات` : 'إنجاز شات';
}

/* ---------- open conversation ---------- */
async function openConversation(conv) {
  state.active = conv;
  state.messages = []; state.receipts = {}; state.members = []; state.signed = {};
  state.reactions = {}; state.typing = {}; clearReply();
  document.body.classList.add('chat-open', 'has-chat');
  clear($('#messages'));
  renderChatHeader();
  renderConversations();

  const [{ data: members }, { data: msgs, error }] = await Promise.all([
    sb.rpc('conversation_members_list', { p_conv: conv.id }),
    sb.from('messages').select('*').eq('conversation_id', conv.id).order('created_at', { ascending: true }).limit(300)
  ]);
  if (error) toast('مش قادر أجيب الرسائل: ' + error.message, true);
  state.members = members || [];
  state.messages = msgs || [];
  renderChatHeader();
  loadPresenceInfo();
  await loadReceipts(state.messages.map(m => m.id));
  await signAttachments(state.messages);
  await loadReactions(state.messages.map(m => m.id));
  renderMessages();
  scrollBottom(true);
  markDeliveredAndRead();
  startTypingChannel();
  hydratePreviews();
}

async function loadReactions(ids) {
  if (!ids || !ids.length) return;
  const { data, error } = await sb.from('message_reactions').select('message_id,user_id,emoji').in('message_id', ids);
  if (error) { console.warn('reactions', error); return; }
  state.reactions = {};
  for (const r of data || []) {
    const map = state.reactions[r.message_id] = state.reactions[r.message_id] || {};
    (map[r.emoji] = map[r.emoji] || []).push(r.user_id);
  }
}

/* re-fetch the open conversation (covers messages missed while the realtime socket was down) */
let lastResync = 0;
async function resyncActive(force) {
  if (!state.active) return;
  const now = Date.now();
  if (!force && now - lastResync < 4000) return;
  lastResync = now;
  const conv = state.active;
  const { data: msgs, error } = await sb.from('messages').select('*')
    .eq('conversation_id', conv.id).order('created_at', { ascending: true }).limit(300);
  if (error || !state.active || state.active.id !== conv.id) return;
  const known = new Set(state.messages.map(m => m.id));
  const fresh = (msgs || []).filter(m => !known.has(m.id));
  const changed = (msgs || []).length !== state.messages.length || fresh.length > 0;
  if (!changed) return;
  state.messages = msgs || [];
  await loadReceipts(state.messages.map(m => m.id));
  await signAttachments(state.messages);
  renderMessages();
  scrollBottom();
  if (fresh.length) markDeliveredAndRead();
  refreshConversations();
}

function renderChatHeader() {
  const c = state.active; if (!c) return;
  $('#chat-title').textContent = convLabel(c);
  const others = state.members.filter(m => m.user_id !== state.me.id);
  if (c.kind === 'group') {
    $('#chat-sub').textContent = state.members.length + ' أعضاء: ' + state.members.map(m => m.display_name || m.username).slice(0, 4).join('، ') + (state.members.length > 4 ? '…' : '');
    $('#chat-avatar').textContent = '👥';
  } else {
    const peer = others[0];
    $('#chat-sub').textContent = peer ? ('@' + peer.username + ' · ' + lastSeenText(peer.user_id)) : '';
    $('#chat-avatar').textContent = initials(others[0] ? (others[0].display_name || others[0].username) : '?');
  }
  $('#chat-avatar').style.background = colorFor(c.id);
}

async function loadReceipts(ids) {
  state.receipts = {};
  if (!ids.length) return;
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const { data } = await sb.from('message_receipts').select('*').in('message_id', chunk);
    for (const r of (data || [])) {
      (state.receipts[r.message_id] = state.receipts[r.message_id] || []).push(r);
    }
  }
}

async function signAttachments(msgs) {
  const paths = [...new Set(msgs.filter(m => m.attachment_path).map(m => m.attachment_path))];
  if (!paths.length) return;
  const { data, error } = await sb.storage.from('chat-media').createSignedUrls(paths, 60 * 60 * 12);
  if (error) { console.warn('signed urls', error); return; }
  for (const row of (data || [])) {
    if (row.path && row.signedUrl) state.signed[row.path] = row.signedUrl;
  }
}

/* ---------- messages ---------- */
function tickState(m) {
  const others = state.members.filter(x => x.user_id !== m.sender_id).map(x => x.user_id);
  if (!others.length) return 'sent';
  const recs = (state.receipts[m.id] || []).filter(r => others.includes(r.user_id));
  if (recs.filter(r => r.read_at).length >= others.length) return 'read';
  if (recs.some(r => r.delivered_at)) return 'delivered';
  return 'sent';
}
const TICKS = { sent: '✓', delivered: '✓✓', read: '✓✓' };

function senderName(id) {
  const m = state.members.find(x => x.user_id === id);
  return m ? (m.display_name || m.username) : 'عضو';
}

function messageNode(m) {
  const own = m.sender_id === state.me.id;
  const node = el('div', { class: 'msg ' + (own ? 'own' : 'other'), 'data-mid': m.id });
  if (!own && state.active.kind === 'group') node.append(el('div', { class: 'sender', text: senderName(m.sender_id) }));

  if (m.attachment_path) {
    const url = state.signed[m.attachment_path];
    if (m.kind === 'image') {
      if (url) {
        const img = el('img', { class: 'att', src: url, alt: m.attachment_name || 'صورة', loading: 'lazy' });
        img.addEventListener('click', () => window.open(url, '_blank'));
        node.append(img);
      } else node.append(el('div', { class: 'fsize', text: '⏳ الصورة بتحمّل…' }));
    } else if (m.kind === 'audio') {
      if (url) node.append(el('audio', { controls: 'controls', preload: 'none', src: url }));
      else node.append(el('div', { class: 'fsize', text: '⏳ الصوت بتحمّل…' }));
    } else {
      const a = el('a', { class: 'file-card', href: url || '#', target: '_blank', rel: 'noopener' },
        el('div', { text: '📄', style: 'font-size:18px' }),
        el('div', {}, el('div', { class: 'fname', text: m.attachment_name || 'ملف' }), el('div', { class: 'fsize', text: fmtSize(m.attachment_size) })));
      if (!url) a.addEventListener('click', (e) => { e.preventDefault(); toast('الملف لسه بتحمّل، جرّب بعد لحظة'); });
      node.append(a);
    }
  }
  if (m.reply_to) {
    const target = state.messages.find(x => x.id === m.reply_to);
    const who = target ? (target.sender_id === state.me.id ? 'أنت' : senderName(target.sender_id)) : 'رسالة';
    const txt = target ? (target.body || (target.kind === 'image' ? '📷 صورة' : target.kind === 'audio' ? '🎙 صوت' : '📄 ملف')) : '…';
    node.append(el('div', { class: 'quote' },
      el('div', { class: 'qwho', text: who }),
      el('div', { class: 'qtext', text: String(txt).slice(0, 120) })));
  }
  if (m.body) node.append(el('div', { class: 'body', text: m.body }));
  const firstUrl = (String(m.body || '').match(/https?:\/\/[^\s]+/i) || [])[0];
  if (firstUrl) node.append(el('div', { class: 'lp', 'data-lp': firstUrl }));
  const reacts = state.reactions[m.id] || {};
  const emojis = Object.keys(reacts);
  if (emojis.length) {
    const bar = el('div', { class: 'reacts' });
    for (const e of emojis) {
      const mine = (reacts[e] || []).includes(state.me.id);
      bar.append(el('button', { class: 'react' + (mine ? ' mine' : ''), type: 'button', text: e + ' ' + reacts[e].length,
        onclick: (ev) => { ev.stopPropagation(); toggleReaction(m, e); } }));
    }
    node.append(bar);
  }

  const t = tickState(m);
  const meta = el('div', { class: 'meta' }, el('span', { text: fmtTime(m.created_at) }));
  if (own) meta.append(el('span', { class: 'ticks ' + t, 'data-tick-for': m.id, text: TICKS[t] }));
  node.append(meta);
  if (own) {
    const del = el('button', { class: 'msg-del', type: 'button', title: 'حذف الرسالة', text: '🗑' });
    del.addEventListener('click', (e) => { e.stopPropagation(); deleteMessage(m); });
    node.append(del);
  }
  let holdTimer = null;
  const cancel = () => { if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; } };
  node.addEventListener('touchstart', () => { cancel(); holdTimer = setTimeout(() => { holdTimer = null; openMessageSheet(m); }, 500); }, { passive: true });
  node.addEventListener('touchend', cancel);
  node.addEventListener('touchmove', cancel);
  node.addEventListener('contextmenu', (e) => { e.preventDefault(); openMessageSheet(m); });
  return node;
}

const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

function openMessageSheet(m) {
  const own = m.sender_id === state.me.id;
  const row = el('div', { class: 'react-pick' });
  for (const e of REACTIONS) row.append(el('button', { class: 'react-btn', type: 'button', text: e, onclick: () => { closeModal(); toggleReaction(m, e); } }));
  openModal(el('div', {},
    el('h2', { text: 'الرسالة' }),
    el('p', { class: 'sub', text: String(m.body || '').slice(0, 120) || 'مرفق' }),
    row,
    el('div', { class: 'row' }, el('button', { class: 'ghost', text: 'رد باقتباس', onclick: () => { closeModal(); setReplyTo(m); } })),
    own ? el('div', { class: 'row' }, el('button', { class: 'ghost', text: '🗑 حذف', onclick: () => { closeModal(); deleteMessage(m); } })) : null,
    el('div', { class: 'row' }, el('button', { class: 'ghost', text: 'إغلاق', onclick: closeModal }))));
}

async function toggleReaction(m, emoji) {
  const mine = ((state.reactions[m.id] || {})[emoji] || []).includes(state.me.id);
  if (mine) {
    const { error } = await sb.from('message_reactions').delete().eq('message_id', m.id).eq('user_id', state.me.id);
    if (error) { toast(error.message, true); return; }
    applyReaction(m.id, emoji, state.me.id, false);
  } else {
    const { error } = await sb.from('message_reactions').upsert({ message_id: m.id, user_id: state.me.id, emoji });
    if (error) { toast(error.message, true); return; }
    applyReaction(m.id, emoji, state.me.id, true);
  }
}

function applyReaction(mid, emoji, uid, add) {
  const map = state.reactions[mid] = state.reactions[mid] || {};
  const list = map[emoji] = map[emoji] || [];
  const i = list.indexOf(uid);
  if (add && i < 0) list.push(uid);
  if (!add && i >= 0) list.splice(i, 1);
  if (!list.length) delete map[emoji];
  const m = state.messages.find(x => x.id === mid);
  const node = document.querySelector('[data-mid="' + mid + '"]');
  if (m && node) node.replaceWith(messageNode(m));
}

function inviteSection() {
  const box = el('div', {});
  const codeBox = el('div', {});
  const redeemInput = el('input', { type: 'text', placeholder: 'كود الدعوة (8 حروف)' });
  const mkBtn = el('button', { class: 'ghost sm', text: '🎟 اعمل كود دعوة', onclick: async () => {
    const { data, error } = await sb.rpc('create_invite');
    if (error) { toast(error.message, true); return; }
    clear(codeBox);
    const code = String(data || '');
    codeBox.append(el('div', { class: 'invite-box' },
      el('div', { class: 'invite-code', text: code }),
      el('div', { class: 'row' }, el('button', { class: 'ghost sm', text: 'نسخ الكود', onclick: () => { try { navigator.clipboard.writeText(code); toast('اتنسخ'); } catch (e) { toast('انسخه بإيدك', true); } } })),
      el('div', { id: 'qr-box' }),
      el('p', { class: 'sub', text: 'الكود صالح 7 أيام ولمرة واحدة.' })));
    try {
      if (window.QRCode) new QRCode(document.getElementById('qr-box'), { text: 'ingaz:' + code, width: 160, height: 160 });
    } catch (e) {}
  } });
  const redeemBtn = el('button', { class: 'primary sm', text: 'دخول بالكود', onclick: async () => {
    const { data, error } = await sb.rpc('redeem_invite', { p_code: redeemInput.value.trim() });
    if (error) { toast(error.message, true); return; }
    closeModal();
    await refreshConversations();
    const conv = state.convs.find(c => c.id === data);
    if (conv) openConversation(conv);
    toast('اتضفت المحادثة');
  } });
  box.append(el('div', { class: 'row' }, mkBtn), codeBox,
    el('div', { class: 'row' }, redeemInput), el('div', { class: 'row' }, redeemBtn));
  return box;
}

/* ---------- delete conversation (0.7.1) ---------- */
function openDeleteConvDialog(c) {
  const run = async (forEveryone) => {
    const { error } = await sb.rpc('delete_conversation', { p_conv: c.id, p_for_everyone: forEveryone });
    if (error) { toast('مش قادر أحذف: ' + (error.message || ''), true); return; }
    closeModal();
    if (state.active && state.active.id === c.id) {
      state.active = null;
      state.messages = []; state.receipts = {}; state.members = []; state.reactions = {}; state.typing = {};
      document.body.classList.remove('chat-open');
      clear($('#messages'));
      renderChatHeader();
    }
    await refreshConversations();
    toast(forEveryone ? 'اتحذفت للطرفين' : 'اتشالت من عندك');
  };
  const confirmScreen = (forEveryone) => {
    openModal(el('div', {},
      el('h2', { text: forEveryone ? 'تأكيد الحذف للطرفين' : 'تأكيد الحذف عندك' }),
      el('p', { class: 'sub', text: convLabel(c) }),
      el('p', { class: 'sub', text: forEveryone
        ? 'المحادثة ورسائلها هتختفي عند الطرفين، ومش هينفع ترجع. الخطوة دي مش قابلة للتراجع.'
        : 'المحادثة هتختفي من قائمتك بس، وترجع تظهر لو وصلت رسالة جديدة.' }),
      el('div', { class: 'row' }, el('button', { class: 'ghost danger', text: forEveryone ? '🗑 أيوه، احذف للطرفين' : '🙈 أيوه، احذف عندي',
        onclick: () => run(forEveryone) })),
      el('div', { class: 'row' }, el('button', { class: 'ghost', text: 'رجوع', onclick: () => openDeleteConvDialog(c) }))));
  };
  openModal(el('div', {},
    el('h2', { text: 'حذف المحادثة' }),
    el('p', { class: 'sub', text: convLabel(c) }),
    el('div', { class: 'row' }, el('button', { class: 'ghost', text: '🙈 حذف عندي بس', onclick: () => confirmScreen(false) })),
    el('div', { class: 'row' }, el('button', { class: 'ghost danger', text: '🗑 حذف للطرفين', onclick: () => confirmScreen(true) })),
    el('div', { class: 'row' }, el('button', { class: 'ghost', text: 'إلغاء', onclick: closeModal }))));
}

/* ---------- rename conversation (0.7.2) ---------- */
async function resetConvName(c) {
  const { error } = await sb.rpc('conv_rename', { p_conv: c.id, p_title: null });
  if (error) { toast('مش قادر أرجع الاسم: ' + (error.message || ''), true); return; }
  closeModal();
  if (state.active && state.active.id === c.id) state.active.custom_title = null;
  await refreshConversations();
  if (state.active && state.active.id === c.id) renderChatHeader();
  toast('رجع الاسم الافتراضي');
}

function openRenameDialog(c) {
  const input = el('input', { type: 'text', value: (c.custom_title || ''), placeholder: convDefaultLabel(c), maxlength: '60' });
  const save = async () => {
    const title = input.value.trim();
    const { error } = await sb.rpc('conv_rename', { p_conv: c.id, p_title: title || null });
    if (error) { toast('مش قادر أسمي: ' + (error.message || ''), true); return; }
    closeModal();
    if (state.active && state.active.id === c.id) state.active.custom_title = title || null;
    await refreshConversations();
    if (state.active && state.active.id === c.id) renderChatHeader();
    toast(title ? 'اتسمت: ' + title : 'رجع الاسم الافتراضي');
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
  openModal(el('div', {},
    el('h2', { text: 'تسمية المحادثة' }),
    el('p', { class: 'sub', text: 'الاسم ده هيظهر عندك انت بس، في القائمة وفي هيدر الشات.' }),
    el('div', { class: 'row' }, input),
    el('div', { class: 'row' }, el('button', { class: 'ghost', text: '💾 حفظ الاسم', onclick: save })),
    el('div', { class: 'row' }, el('button', { class: 'ghost', text: 'إلغاء', onclick: closeModal }))));
  setTimeout(() => input.focus(), 50);
}

function openConvSheet(c) {
  const muted = c.muted_until && new Date(c.muted_until) > new Date();
  const pinned = !!c.pinned_at;
  const archived = !!c.archived_at;
  const act = async (fn, okMsg) => { const { error } = await fn(); if (error) { toast(error.message, true); return; } closeModal(); await refreshConversations(); toast(okMsg); };
  openModal(el('div', {},
    el('h2', { text: convLabel(c) }),
    el('p', { class: 'sub', text: c.kind === 'group' ? (c.member_count || 0) + ' أعضاء' : '@' + (c.peer_username || '') }),
    el('div', { class: 'row' }, el('button', { class: 'ghost', text: pinned ? '📌 إلغاء التثبيت' : '📌 تثبيت',
      onclick: () => act(() => sb.rpc('conv_pin', { p_conv: c.id, p_pinned: !pinned }), pinned ? 'اتشال التثبيت' : 'اتثبت') })),
    el('div', { class: 'row' },
      el('button', { class: 'ghost sm', text: '🔕 ساعة', onclick: () => act(() => sb.rpc('conv_mute', { p_conv: c.id, p_minutes: 60 }), 'مكتوم ساعة') }),
      el('button', { class: 'ghost sm', text: '8 ساعات', onclick: () => act(() => sb.rpc('conv_mute', { p_conv: c.id, p_minutes: 480 }), 'مكتوم 8 ساعات') }),
      el('button', { class: 'ghost sm', text: 'يوم', onclick: () => act(() => sb.rpc('conv_mute', { p_conv: c.id, p_minutes: 1440 }), 'مكتوم يوم') })),
    muted ? el('div', { class: 'row' }, el('button', { class: 'ghost', text: '🔔 إلغاء الكتم', onclick: () => act(() => sb.rpc('conv_mute', { p_conv: c.id, p_minutes: 0 }), 'الكتم اتلغى') })) : null,
    el('div', { class: 'row' }, el('button', { class: 'ghost', text: archived ? '📤 رجّع من الأرشيف' : '🗄 أرشفة',
      onclick: () => act(() => sb.rpc('conv_archive', { p_conv: c.id, p_archived: !archived }), archived ? 'رجع من الأرشيف' : 'اتأرشف') })),
    el('div', { class: 'row' }, el('button', { class: 'ghost', text: '🔵 تعليم كغير مقروء',
      onclick: () => act(() => sb.rpc('conv_mark_unread', { p_conv: c.id }), 'اتعلم كغير مقروء') })),
    el('div', { class: 'row' }, el('button', { class: 'ghost danger', text: '🗑 حذف المحادثة',
      onclick: () => openDeleteConvDialog(c) })),
    el('div', { class: 'row' }, el('button', { class: 'ghost', text: '✏️ تسمية المحادثة', onclick: () => openRenameDialog(c) })),
    (c.custom_title || '').trim() ? el('div', { class: 'row' }, el('button', { class: 'ghost', text: '↩️ إعادة الاسم الافتراضي',
      onclick: () => resetConvName(c) })) : null,
    el('div', { class: 'row' }, el('button', { class: 'ghost', text: 'إغلاق', onclick: closeModal }))));
}

/* ---------- reply + typing ---------- */
function setReplyTo(m) {
  state.replyTo = m;
  const bar = $('#reply-bar');
  if (!bar) return;
  bar.classList.remove('hidden');
  $('#reply-to-name').textContent = m.sender_id === state.me.id ? 'نفسك' : senderName(m.sender_id);
  $('#reply-to-text').textContent = String(m.body || (m.kind === 'image' ? '📷 صورة' : m.kind === 'audio' ? '🎙 صوت' : '📄 ملف')).slice(0, 90);
  $('#msg-input').focus();
}
function clearReply() {
  state.replyTo = null;
  const bar = $('#reply-bar'); if (bar) bar.classList.add('hidden');
}
function startTypingChannel() {
  if (state.typeChannel) { try { sb.removeChannel(state.typeChannel); } catch (e) {} state.typeChannel = null; }
  if (!state.active) return;
  const convId = state.active.id;
  state.typeChannel = sb.channel('typing:' + convId, { config: { broadcast: { self: false } } })
    .on('broadcast', { event: 'typing' }, (p) => {
      const who = p?.payload?.u; if (!who || who === state.me.username) return;
      state.typing[who] = Date.now();
      renderTyping();
    }).subscribe();
}
function renderTyping() {
  const now = Date.now();
  const names = Object.keys(state.typing).filter(u => now - state.typing[u] < 4000);
  const box = $('#typing-ind');
  if (!box) return;
  if (!names.length) { box.classList.add('hidden'); box.textContent = ''; return; }
  box.classList.remove('hidden');
  box.textContent = names.map(u => '@' + u).join('، ') + ' بيكتب…';
}
function sendTyping() {
  if (!state.typeChannel || !state.me) return;
  const now = Date.now();
  if (now - state.lastTypingSent < 1500) return;
  state.lastTypingSent = now;
  try { state.typeChannel.send({ type: 'broadcast', event: 'typing', payload: { u: state.me.username } }); } catch (e) {}
}

/* ---------- link previews ---------- */
const LP_CACHE = {};
async function hydratePreviews() {
  const nodes = [...document.querySelectorAll('[data-lp]')].slice(-3);
  for (const box of nodes) {
    if (box.dataset.done) continue;
    const url = box.getAttribute('data-lp');
    if (!url) continue;
    box.dataset.done = '1';
    let info = LP_CACHE[url];
    if (!info) {
      try {
        const { data, error } = await sb.functions.invoke('link-preview', { body: { url } });
        if (error) continue;
        info = data; LP_CACHE[url] = info;
      } catch (e) { continue; }
    }
    if (!info || (!info.title && !info.description && !info.image)) { box.remove(); continue; }
    clear(box);
    const host = info.site || (() => { try { return new URL(url).hostname; } catch { return ''; } })();
    box.append(el('a', { class: 'lp-card', href: url, target: '_blank', rel: 'noopener' },
      info.image ? el('img', { class: 'lp-img', src: info.image, alt: '', loading: 'lazy' }) : null,
      el('div', { class: 'lp-txt' },
        el('div', { class: 'lp-site', text: host }),
        el('div', { class: 'lp-title', text: info.title || host }),
        info.description ? el('div', { class: 'lp-desc', text: info.description }) : null)));
  }
}

/* ---------- web push ---------- */
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
async function ensurePush() {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    if (!CFG.vapid || !state.me) return;
    if (Notification.permission !== 'granted') return;
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(CFG.vapid) });
    }
    const j = sub.toJSON();
    if (!j.endpoint || !j.keys) return;
    await sb.from('push_subscriptions').upsert({
      user_id: state.me.id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth,
      ua: navigator.userAgent.slice(0, 180), last_seen_at: new Date().toISOString(),
    }, { onConflict: 'endpoint' });
  } catch (e) { console.warn('push subscribe', e); }
}

/* ---------- background notifications on the Android build (ntfy.sh, 0.8.0) ---------- */
function randomTopic() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return 'ingaz-' + [...b].map(x => x.toString(16).padStart(2, '0')).join('');
}

async function ensureNativePush() {
  const P = pushPlugin();
  if (!P) { state.push = { ok: false, detail: 'ملحق الإشعارات مش موجود' }; renderPushNotice(); return; }
  try {
    let row = null;
    const cur = await sb.from('ntfy_topics').select('topic').eq('user_id', state.me.id).maybeSingle();
    if (cur.data && cur.data.topic) row = cur.data;
    if (!row) {
      const topic = randomTopic();
      const ins = await sb.from('ntfy_topics').insert({ user_id: state.me.id, topic }).select('topic').single();
      if (ins.error) {
        const again = await sb.from('ntfy_topics').select('topic').eq('user_id', state.me.id).maybeSingle();
        if (again.data && again.data.topic) row = again.data;
        else { state.push = { ok: false, detail: ins.error.message }; renderPushNotice(); return; }
      } else row = ins.data;
    }
    const st = await P.start({ topic: row.topic });
    const denied = st && st.permission === 'denied';
    state.push = { ok: !!(st && st.running) && !denied, detail: denied ? 'الإذن مرفوض من إعدادات الموبايل' : String((st && st.state) || '') };
  } catch (e) {
    state.push = { ok: false, detail: String((e && e.message) || e) };
  }
  renderPushNotice();
}

function renderPushNotice() {
  if (!NATIVE) return;
  let bar = $('#push-notice');
  let dismissed = false;
  try { dismissed = sessionStorage.getItem('ingaz-push-dismiss') === '1'; } catch (e) {}
  if (state.push.ok || dismissed) { if (bar) bar.remove(); return; }
  if (!bar) {
    const side = $('#sidebar');
    if (!side) return;
    bar = el('div', { id: 'push-notice', class: 'push-notice' });
    side.insertBefore(bar, side.querySelector('.searchbar'));
  }
  clear(bar);
  bar.append(
    el('span', { class: 'push-notice-txt', text: '🔕 إشعارات الخلفية مش شغالة' + (state.push.detail ? ' — ' + state.push.detail : '') }),
    el('button', { class: 'ghost sm', text: 'تفعيل', onclick: async () => {
      await ensureNativePush();
      toast(state.push.ok ? 'الإشعارات اتفعّلت ✅' : 'لسه مش شغالة: ' + state.push.detail, !state.push.ok);
    } }),
    el('button', { class: 'icon-btn', title: 'إخفاء', text: '✕', onclick: () => {
      try { sessionStorage.setItem('ingaz-push-dismiss', '1'); } catch (e) {}
      bar.remove();
    } }));
}

function pushStatusText() {
  if (NATIVE) {
    if (state.push.ok) return 'شغالة في الخلفية ✅';
    return 'مش شغالة — ' + (state.push.detail || 'لسه ما اشتغلتش');
  }
  if (!('Notification' in window)) return 'المتصفح مش بيدعمها';
  if (Notification.permission === 'granted') return 'شغالة في المتصفح ✅';
  if (Notification.permission === 'denied') return 'مرفوضة من المتصفح';
  return 'محتاجة إذن المتصفح';
}

async function deleteMessage(m) {
  if (!m || m.sender_id !== state.me.id) return;
  if (!window.confirm('تحذف الرسالة دي للجميع؟')) return;
  const { error } = await sb.from('messages').delete().eq('id', m.id);
  if (error) { toast('مش قادر أحذف: ' + mapAuthError(error)); return; }
  state.messages = state.messages.filter(x => x.id !== m.id);
  const node = document.querySelector('[data-mid="' + m.id + '"]');
  if (node) node.remove();
  toast('اتحذفت');
}

function renderMessages() {
  const box = $('#messages'); clear(box);
  let lastDay = null;
  for (const m of state.messages) {
    const k = dayKey(m.created_at);
    if (k !== lastDay) { box.append(el('div', { class: 'day-sep', text: fmtDay(m.created_at) })); lastDay = k; }
    box.append(messageNode(m));
  }
  if (!state.messages.length) box.append(el('div', { class: 'empty', text: 'مفيش رسائل لسه — ابدأ الكلام.' }));
}

function appendMessage(m) {
  state.messages.push(m);
  setTimeout(hydratePreviews, 300);
  const box = $('#messages');
  const empty = box.querySelector('.empty'); if (empty) empty.remove();
  const lastSep = [...box.querySelectorAll('.day-sep')].pop();
  const needSep = !lastSep || lastSep.textContent !== fmtDay(m.created_at);
  if (needSep) box.append(el('div', { class: 'day-sep', text: fmtDay(m.created_at) }));
  box.append(messageNode(m));
  scrollBottom();
}

function scrollBottom(force) {
  const box = $('#messages');
  const near = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
  if (force || near) box.scrollTop = box.scrollHeight;
}

async function markDeliveredAndRead() {
  if (!state.active) return;
  try { await sb.rpc('mark_delivered', { p_conv: state.active.id }); } catch (e) { /* offline is fine */ }
  if (!document.hidden) {
    try { await sb.rpc('mark_read', { p_conv: state.active.id }); } catch (e) {}
    state.convs = state.convs.map(c => c.id === state.active.id ? { ...c, unread: 0 } : c);
    renderConversations(); updateTitle();
  }
}

/* ---------- send ---------- */
async function sendPayload(payload) {
  if (!state.active) return;
  const row = { conversation_id: state.active.id, sender_id: state.me.id, ...payload };
  if (state.replyTo && !row.reply_to) row.reply_to = state.replyTo.id;
  const { data, error } = await sb.from('messages').insert(row).select().single();
  if (error) { toast('الرسالة مبعتتش: ' + error.message, true); return; }
  clearReply();
  if (!state.messages.some(m => m.id === data.id)) appendMessage(data);
  if (data.attachment_path) {
    await signAttachments([data]);
    const old = $('#messages').querySelector(`[data-mid="${data.id}"]`);
    if (old) old.replaceWith(messageNode(data));
    scrollBottom();
  }
  state.convs = state.convs.map(c => c.id === state.active.id ? { ...c, last_message_at: data.created_at, last_body: data.body, last_kind: data.kind, last_sender: data.sender_id } : c);
  state.convs.sort((a, b) => new Date(b.last_message_at) - new Date(a.last_message_at));
  renderConversations();
}

$('#composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#msg-input');
  const text = input.value.trim();
  if (!text) return;
  input.value = ''; input.style.height = 'auto';
  await sendPayload({ kind: 'text', body: text });
  scrollBottom(true);
});
$('#btn-reply-cancel').addEventListener('click', clearReply);

$('#msg-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#composer').requestSubmit(); }
});
$('#msg-input').addEventListener('input', (e) => {
  sendTyping();
  e.target.style.height = 'auto';
  e.target.style.height = Math.min(120, e.target.scrollHeight) + 'px';
});

/* ---------- attachments ---------- */
$('#btn-attach').addEventListener('click', () => $('#file-input').click());
$('#file-input').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  for (const f of files) await uploadFile(f);
});

function kindFor(file) {
  const t = String(file.type || '').toLowerCase();
  const n = String(file.name || '').toLowerCase();
  if (t.startsWith('image/')) return 'image';
  if (t.startsWith('audio/') || /\.(webm|ogg|opus|mp3|m4a|wav|aac)$/.test(n)) return 'audio';
  return 'file';
}

async function uploadFile(file) {
  if (!state.active) { toast('اختار محادثة الأول', true); return; }
  if (file.size > 25 * 1024 * 1024) { toast('الحد الأقصى 25 ميجا للملف', true); return; }
  const kind = kindFor(file);
  const ext = (file.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'bin';
  const path = `${state.active.id}/${crypto.randomUUID()}.${ext}`;
  toast('بيرفع…');
  const { error } = await sb.storage.from('chat-media').upload(path, file, { contentType: file.type || 'application/octet-stream' });
  if (error) { toast('الرفع فشل: ' + error.message, true); return; }
  await sendPayload({
    kind, body: null, attachment_path: path, attachment_name: file.name,
    attachment_mime: file.type || 'application/octet-stream', attachment_size: file.size
  });
}

/* ---------- voice recording ---------- */
let mediaRecorder = null, chunks = [];
$('#btn-mic').addEventListener('click', async () => {
  if (mediaRecorder) return;
  if (!navigator.mediaDevices || !window.MediaRecorder) { toast('المتصفح مش بيدعم التسجيل هنا', true); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    mediaRecorder = new MediaRecorder(stream);
    chunks = [];
    mediaRecorder.ondataavailable = (ev) => { if (ev.data.size) chunks.push(ev.data); };
    mediaRecorder.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      const blob = new Blob(chunks, { type: mediaRecorder.mimeType || 'audio/webm' });
      mediaRecorder = null;
      clearInterval(state.recTimer);
      $('#recording-bar').classList.add('hidden');
      if (blob.size < 800) { toast('التسجيل قصير جدًا'); return; }
      const file = new File([blob], `voice-${Date.now()}.webm`, { type: blob.type });
      await uploadFile(file);
    };
    mediaRecorder.start();
    $('#recording-bar').classList.remove('hidden');
    let secs = 0;
    state.recTimer = setInterval(() => { secs++; $('#rec-time').textContent = Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0'); }, 1000);
    $('#rec-time').textContent = '0:00';
  } catch (err) {
    mediaRecorder = null;
    toast('مش قادر أوصل للمايك: ' + err.message, true);
  }
});
$('#btn-rec-stop').addEventListener('click', () => { if (mediaRecorder) mediaRecorder.stop(); });
$('#btn-rec-cancel').addEventListener('click', () => {
  if (mediaRecorder) { mediaRecorder.onstop = null; mediaRecorder.stop(); mediaRecorder = null; }
  clearInterval(state.recTimer);
  $('#recording-bar').classList.add('hidden');
});

/* ---------- realtime ---------- */
function subscribeRealtime() {
  if (state.channel) return;
  state.channel = sb.channel('ingaz-chat')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, async (p) => {
      const m = p.new;
      if (m.sender_id === state.me.id) return;
      if (state.active && m.conversation_id === state.active.id) {
        if (!state.messages.some(x => x.id === m.id)) {
          await signAttachments([m]);
          appendMessage(m);
          markDeliveredAndRead();
        }
      } else {
        try { await sb.rpc('mark_delivered', { p_conv: m.conversation_id }); } catch (e) {}
        await refreshConversations();
        const conv = state.convs.find(c => c.id === m.conversation_id);
        if (conv) {
          toast(`${convLabel(conv)}: ${m.kind === 'text' ? (m.body || '').slice(0, 60) : '📎 مرفق'}`);
          notify(convLabel(conv), m.kind === 'text' ? (m.body || '') : 'مرفق جديد');
        }
      }
    })
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'messages' }, (p) => {
      const id = p.old && p.old.id;
      if (!id) return;
      state.messages = state.messages.filter(x => x.id !== id);
      const node = document.querySelector('[data-mid="' + id + '"]');
      if (node) node.remove();
      refreshConversations();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'message_reactions' }, (p) => {
      const row = p.new && p.new.message_id ? p.new : p.old;
      if (!row || !row.message_id) return;
      const add = p.eventType === 'INSERT' || p.eventType === 'UPDATE';
      applyReaction(row.message_id, row.emoji, row.user_id, add);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'message_receipts' }, (p) => {
      const r = p.new && p.new.message_id ? p.new : p.old;
      if (!r || !r.message_id) return;
      const list = state.receipts[r.message_id] = state.receipts[r.message_id] || [];
      const i = list.findIndex(x => x.user_id === r.user_id);
      const row = p.new || r;
      if (i >= 0) list[i] = row; else list.push(row);
      const m = state.messages.find(x => x.id === r.message_id);
      if (m) {
        const t = tickState(m);
        const node = document.querySelector(`[data-tick-for="${m.id}"]`);
        if (node) { node.textContent = TICKS[t]; node.className = 'ticks ' + t; }
      }
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'conversations' }, () => { refreshConversations(); })
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') { resyncActive(true); refreshConversations(); }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        state.channel = null;
        setTimeout(() => { state.channel = null; subscribeRealtime(); }, 3000);
      }
    });
}

function askNotifications() {
  if (!('Notification' in window)) return;
  if (Notification.permission === 'default') {
    setTimeout(() => { Notification.requestPermission().then(() => ensurePush()).catch(() => {}); }, 2500);
  }
}
function notify(title, body) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  if (!document.hidden) return;
  try { new Notification(title, { body, icon: 'icons/icon-192.png', tag: 'ingaz-chat' }); } catch {}
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) markDeliveredAndRead(); });

/* ---------- new chat / group / info / menu ---------- */
$('#btn-new-chat').addEventListener('click', () => {
  const input = el('input', { type: 'search', placeholder: 'اكتب بيوزرنيم أو اسم…' });
  const results = el('div', {});
  const modal = el('div', {},
    el('h2', { text: 'محادثة جديدة' }),
    el('p', { class: 'sub', text: 'دوّر على الشخص ببيوزرنيمه (@username) — أو استخدم كود دعوة.' }),
    input, results,
    el('div', { style: 'height:10px' }),
    inviteSection());
  openModal(modal);
  let t = null;
  const search = async () => {
    const q = input.value.trim();
    clear(results);
    if (q.length < 2) return;
    const { data, error } = await sb.rpc('find_users', { p_query: q });
    if (error) { results.append(el('p', { class: 'error', text: error.message })); return; }
    if (!data || !data.length) { results.append(el('p', { class: 'sub', text: 'مفيش نتايج.' })); return; }
    for (const u of data) {
      results.append(el('div', { class: 'user-row', onclick: async () => {
        const { data: convId, error: e2 } = await sb.rpc('create_dm', { p_username: u.username });
        if (e2) { toast('مش قادر أفتح المحادثة: ' + e2.message, true); return; }
        closeModal();
        await refreshConversations();
        const conv = state.convs.find(c => c.id === convId);
        if (conv) openConversation(conv); else { await refreshConversations(); }
      } },
        el('div', { class: 'avatar', style: 'background:' + colorFor(u.username), text: initials(u.display_name || u.username) }),
        el('div', {}, el('div', { class: 'u-name', text: u.display_name }), el('div', { class: 'u-handle', text: '@' + u.username }))));
    }
  };
  input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(search, 320); });
  setTimeout(() => input.focus(), 60);
});

$('#btn-new-group').addEventListener('click', () => {
  const title = el('input', { type: 'text', placeholder: 'اسم الجروب' });
  const input = el('input', { type: 'search', placeholder: 'ضيف أعضاء ببيوزرنيم…' });
  const results = el('div', {});
  const picked = new Map();
  const chips = el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin-top:10px' });
  const renderChips = () => {
    clear(chips);
    for (const [u, name] of picked) {
      chips.append(el('span', { class: 'badge', style: 'background:var(--teal-l);color:var(--teal-d);cursor:pointer', text: name + ' ✕',
        onclick: () => { picked.delete(u); renderChips(); } }));
    }
  };
  const create = el('button', { class: 'primary', text: 'إنشاء الجروب', onclick: async () => {
    if (!title.value.trim()) { toast('اكتب اسم الجروب', true); return; }
    if (!picked.size) { toast('ضيف عضو واحد على الأقل', true); return; }
    const { data: convId, error } = await sb.rpc('create_group', { p_title: title.value.trim(), p_usernames: [...picked.keys()] });
    if (error) { toast('مش قادر أعمل الجروب: ' + error.message, true); return; }
    closeModal();
    await refreshConversations();
    const conv = state.convs.find(c => c.id === convId);
    if (conv) openConversation(conv);
  } });
  const modal = el('div', {},
    el('h2', { text: 'جروب جديد' }), el('p', { class: 'sub', text: 'اسم الجروب والأعضاء.' }),
    title, el('div', { style: 'height:8px' }), input, chips, results,
    el('div', { class: 'row' }, create));
  openModal(modal);
  let t = null;
  input.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      const q = input.value.trim(); clear(results);
      if (q.length < 2) return;
      const { data } = await sb.rpc('find_users', { p_query: q });
      for (const u of (data || [])) {
        const row = el('div', { class: 'user-row' + (picked.has(u.username) ? ' picked' : ''), onclick: () => {
          if (picked.has(u.username)) picked.delete(u.username); else picked.set(u.username, u.display_name || u.username);
          row.classList.toggle('picked'); renderChips();
        } },
          el('div', { class: 'avatar', style: 'background:' + colorFor(u.username), text: initials(u.display_name || u.username) }),
          el('div', {}, el('div', { class: 'u-name', text: u.display_name }), el('div', { class: 'u-handle', text: '@' + u.username })));
        results.append(row);
      }
    }, 320);
  });
});

$('#btn-chat-info').addEventListener('click', async () => {
  const c = state.active; if (!c) return;
  const rows = [
    el('div', { class: 'kv' }, el('span', { text: 'النوع' }), el('span', { text: c.kind === 'group' ? 'جروب' : 'محادثة فردية' })),
    el('div', { class: 'kv' }, el('span', { text: 'الأعضاء' }), el('span', { text: String(state.members.length) })),
    ...state.members.map(m => el('div', { class: 'kv' }, el('span', { text: (m.display_name || m.username) + (m.user_id === state.me.id ? ' (أنا)' : '') }), el('span', { text: '@' + m.username })))
  ];
  const addBox = c.kind === 'group' ? (() => {
    const inp = el('input', { type: 'text', placeholder: 'بيوزرنيم عضو جديد' });
    const btn = el('button', { class: 'primary', text: 'إضافة', onclick: async () => {
      const { error } = await sb.rpc('add_group_member', { p_conv: c.id, p_username: inp.value.trim().toLowerCase() });
      if (error) { toast('مش قادر أضيف: ' + error.message, true); return; }
      toast('اتضاف'); inp.value = '';
      const { data } = await sb.rpc('conversation_members_list', { p_conv: c.id });
      state.members = data || []; renderChatHeader();
    } });
    return el('div', { class: 'row' }, inp, btn);
  })() : null;
  openModal(el('div', {},
    el('h2', { text: convLabel(c) }),
    el('p', { class: 'sub', text: c.kind === 'group' ? (c.member_count || 0) + ' أعضاء' : '@' + (c.peer_username || '') }),
    ...rows, addBox,
    el('div', { class: 'row' }, el('button', { class: 'ghost', text: 'إغلاق', onclick: closeModal }))));
});

$('#me-avatar').addEventListener('click', () => {
  const nameInput = el('input', { type: 'text', value: state.me.display_name || '' });
  const passInput = el('input', { type: 'password', placeholder: 'باسورد جديد (لو عايز تغيّره)' });
  const save = el('button', { class: 'primary', text: 'حفظ', onclick: async () => {
    const nm = nameInput.value.trim();
    if (nm && nm !== state.me.display_name) {
      const { error } = await sb.from('profiles').update({ display_name: nm }).eq('id', state.me.id);
      if (error) { toast(error.message, true); return; }
      state.me.display_name = nm; showApp(); toast('اتحفظ الاسم');
    }
    if (passInput.value) {
      if (passInput.value.length < 6) { toast('الباسورد 6 حروف على الأقل', true); return; }
      const { error } = await sb.auth.updateUser({ password: passInput.value });
      if (error) { toast('مش قادر أغيّر الباسورد: ' + error.message, true); return; }
      passInput.value = ''; toast('اتغيّر الباسورد');
    }
  } });
  openModal(el('div', {},
    el('h2', { text: 'حسابي' }),
    el('p', { class: 'sub', text: '@' + state.me.username + ' · بيلدر v' + VERSION }),
    el('div', { class: 'row', style: 'justify-content:center' },
      el('button', { class: 'avatar lg', type: 'button', title: 'تغيير الصورة', onclick: pickAvatar,
        style: (state.me.avatar_url ? 'background:url(' + state.me.avatar_url + ') center/cover' : 'background:' + colorFor(state.me.username)),
        text: state.me.avatar_url ? '' : initials(state.me.display_name || state.me.username) })),
    el('div', { class: 'row', style: 'justify-content:center' },
      el('button', { class: 'ghost sm', text: '📷 تغيير الصورة', onclick: pickAvatar })),
    el('label', { class: 'field', text: 'الاسم الظاهر' }, nameInput),
    el('div', { style: 'height:8px' }),
    el('label', { class: 'field', text: 'باسورد جديد' }, passInput),
    el('div', { class: 'row' }, save),
    el('div', { class: 'row' },
      el('button', { class: 'ghost', text: 'مفاتيح API', onclick: apiKeysModal }),
      adminModalButton(),
      el('button', { class: 'ghost', text: 'عن التطبيق', onclick: aboutModal }),
      el('button', { class: 'ghost', text: 'خروج', onclick: async () => {
        if (NATIVE && pushPlugin()) { try { await pushPlugin().stop(); } catch (e) {} }
        try { localStorage.removeItem('ingaz-seen-user'); } catch (e) {}
        await sb.auth.signOut(); location.reload();
      } }))));
});

$('#link-about').addEventListener('click', aboutModal);
function aboutModal() {
  openModal(el('div', {},
    el('h2', { text: 'عن التطبيق' }),
    el('p', { class: 'sub', text: 'إنجاز شات — نسخة تجريبية' }),
    el('div', { class: 'kv' }, el('span', { text: 'الإصدار' }), el('span', { text: 'v' + VERSION })),
    el('div', { class: 'kv' }, el('span', { text: 'الواجهة' }), el('span', { text: 'عربي RTL' })),
    el('div', { class: 'kv' }, el('span', { text: 'الحساب' }), el('span', { text: 'بيوزرنيم + باسورد بدون موبايل' })),
    el('div', { class: 'kv' }, el('span', { text: 'الرسائل' }), el('span', { text: 'نص، صور، ملفات، صوتيات' })),
    el('div', { class: 'kv' }, el('span', { text: 'حالة التسليم والقراءة' }), el('span', { text: 'شغالة' })),
    el('div', { class: 'kv' }, el('span', { text: 'المنصة' }), el('span', { text: NATIVE ? 'أندرويد (APK)' : 'متصفح / ويب' })),
    el('div', { class: 'kv' }, el('span', { text: 'الإشعارات' }), el('span', { text: pushStatusText() })),
    el('div', { class: 'note', text: 'التشفير: الاتصال مشفّر TLS، والبيانات معزولة لكل مستخدم على السيرفر (Row Level Security). مفيش تشفير من الطرف للطرف (E2E) في النسخة دي.' }),
    el('div', { class: 'note', text: 'الملفات: حد أقصى 25 ميجا للملف. إشعارات الويب بتشتغل من المتصفح، وإشعارات الأندرويد بتشتغل والتطبيق مقفول عن طريق خدمة ntfy.sh المجانية (بدون تخزين للرسالة على سيرفرها).' }),
    el('div', { class: 'note', text: 'نسخة الـAPK بتفضل شغالة في الخلفية عشان الإشعارات توصلك — هتلاقي إشعار ثابت صغير «الإشعارات شغالة في الخلفية»، ده طبيعي.' }),
    el('div', { class: 'row' }, el('button', { class: 'ghost', text: 'إغلاق', onclick: closeModal }))));
}

/* ---------- mobile back ---------- */
$('#btn-back').addEventListener('click', () => {
  document.body.classList.remove('chat-open');
  state.active = null;
  renderConversations();
});


/* ---------- presence (online / last seen) ---------- */
const presence = { online: new Set(), channel: null, seen: {} };
function startPresence() {
  presence.channel = sb.channel('presence:lobby', { config: { presence: { key: state.me.id } } });
  presence.channel
    .on('presence', { event: 'sync' }, () => {
      const st = presence.channel.presenceState();
      presence.online = new Set(Object.keys(st || {}));
      renderChatHeader(); renderConversations();
    })
    .subscribe(async (status) => {
      if (status === 'SUBSCRIBED') await presence.channel.track({ username: state.me.username, at: Date.now() });
    });
  const beat = () => { sb.rpc('touch_last_seen').then(() => {}, () => {}); };
  beat(); setInterval(beat, 60000);
}
async function loadPresenceInfo() {
  if (!state.active) return;
  const { data } = await sb.rpc('member_presence', { p_conv: state.active.id });
  presence.seen = {};
  for (const r of (data || [])) presence.seen[r.user_id] = r.last_seen_at;
  renderChatHeader();
}
function lastSeenText(uid) {
  if (presence.online.has(uid)) return 'متصل الآن';
  const iso = presence.seen[uid];
  if (!iso) return 'آخر ظهور غير معروف';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'آخر ظهور دلوقتي';
  if (mins < 60) return `آخر ظهور قبل ${mins} دقيقة`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `آخر ظهور قبل ${hrs} ساعة`;
  return 'آخر ظهور ' + fmtShort(iso);
}

/* ---------- avatar (0.7.0) ---------- */
function resizeImage(file, size) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        const s0 = Math.min(img.width, img.height);
        c.width = c.height = size;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, (img.width - s0) / 2, (img.height - s0) / 2, s0, s0, 0, 0, size, size);
        c.toBlob((b) => { URL.revokeObjectURL(url); b ? resolve(b) : reject(new Error('blob failed')); }, 'image/jpeg', 0.85);
      } catch (e) { URL.revokeObjectURL(url); reject(e); }
    };
    img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
    img.src = url;
  });
}

async function pickAvatar() {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = 'image/*';
  inp.onchange = async () => {
    const f = inp.files && inp.files[0];
    if (!f) return;
    if (f.size > 8 * 1024 * 1024) { toast('الصورة كبيرة — اختار صورة أصغر', true); return; }
    toast('بجهّز الصورة…');
    let blob;
    try { blob = await resizeImage(f, 256); } catch (e) { toast('مش قادر أقرأ الصورة', true); return; }
    const path = state.me.id + '/' + Date.now() + '.jpg';
    const { error } = await sb.storage.from('avatars').upload(path, blob, { contentType: 'image/jpeg', upsert: true });
    if (error) { toast('مش قادر أرفع الصورة: ' + error.message, true); return; }
    const pub = sb.storage.from('avatars').getPublicUrl(path).data.publicUrl;
    const { error: e2 } = await sb.rpc('update_profile', { p_display_name: null, p_avatar_url: pub });
    if (e2) { toast('مش قادر أحفظ الصورة: ' + e2.message, true); return; }
    state.me.avatar_url = pub;
    showApp();
    toast('الصورة اتحدثت');
  };
  inp.click();
}

/* ---------- API keys (agents) ---------- */
function apiKeysModal() {
  const listBox = el('div', {});
  const nameInput = el('input', { type: 'text', placeholder: 'اسم المفتاح (مثلاً: وكيل نور)' });
  const created = el('div', {});

  async function load() {
    clear(listBox);
    const { data, error } = await sb.rpc('api_key_list');
    if (error) { listBox.append(el('p', { class: 'sub', text: 'مش قادر أجيب المفاتيح: ' + error.message })); return; }
    if (!data || !data.length) { listBox.append(el('p', { class: 'sub', text: 'مفيش مفاتيح لسه — اعمل واحد من تحت.' })); return; }
    for (const k of data) {
      const state = k.revoked_at ? 'ملغي' : (k.last_used_at ? 'آخر استخدام: ' + fmtTime(k.last_used_at) : 'لسه ما استُخدمش');
      listBox.append(el('div', { class: 'kv' }, el('span', { text: k.name }), el('span', { text: state })));
      listBox.append(el('div', { class: 'fsize', text: 'اتعمل: ' + fmtTime(k.created_at) }));
      if (!k.revoked_at) {
        listBox.append(el('div', { class: 'row' }, el('button', { class: 'ghost sm', text: 'إلغاء المفتاح', onclick: async () => {
          const { error } = await sb.rpc('api_key_revoke', { p_id: k.id });
          if (error) { toast(error.message, true); return; }
          toast('المفتاح اتلغى'); load();
        } })));
      }
    }
  }

  const createBtn = el('button', { class: 'primary', text: 'إنشاء مفتاح', onclick: async () => {
    createBtn.disabled = true;
    const { data, error } = await sb.rpc('api_key_create', { p_name: nameInput.value.trim() || 'API key' });
    createBtn.disabled = false;
    if (error) { toast('مش قادر أعمل مفتاح: ' + error.message, true); return; }
    const row = Array.isArray(data) ? data[0] : data;
    const key = row && row.api_key;
    clear(created);
    if (key) {
      const inp = el('input', { type: 'text', readonly: 'readonly', value: key });
      created.append(el('p', { class: 'sub', text: '⚠️ المفتاح ده هيظهر مرة واحدة بس — انسخه دلوقتي.' }));
      created.append(inp);
      created.append(el('div', { class: 'row' }, el('button', { class: 'ghost sm', text: 'نسخ', onclick: () => {
        inp.select(); try { document.execCommand('copy'); toast('اتنسخ'); } catch (e) { toast('انسخه بإيدك', true); }
      } })));
    }
    nameInput.value = '';
    load();
  } });

  openModal(el('div', {},
    el('h2', { text: 'مفاتيح API' }),
    el('p', { class: 'sub', text: 'كل مفتاح بيربط وكيل خارجي بحسابك. المفتاح بيتخزن مشفّر (hash) ومش بيظهر تاني بعد الإنشاء.' }),
    listBox,
    el('div', { style: 'height:10px' }),
    el('label', { class: 'field', text: 'مفتاح جديد' }, nameInput),
    el('div', { class: 'row' }, createBtn),
    created,
    el('div', { class: 'row' }, el('button', { class: 'ghost', text: 'إغلاق', onclick: closeModal }))));
  load();
}

/* ---------- admin panel ---------- */
function adminModalButton() {
  if (!state.me || !state.me.is_admin) return null;
  return el('button', { class: 'ghost', text: 'لوحة الأدمن', onclick: () => { closeModal(); openAdmin(); } });
}
async function openAdmin() {
  $('#admin-screen').classList.remove('hidden');
  await loadAdmin();
}
$('#btn-admin-back').addEventListener('click', () => $('#admin-screen').classList.add('hidden'));

async function loadAdmin() {
  const [{ data: bots }, { data: usage }, { data: log }, { data: acc }] = await Promise.all([
    sb.rpc('admin_bots'), sb.rpc('admin_usage'), sb.rpc('admin_send_log', { p_limit: 60 }), sb.rpc('admin_bot_accuracy')
  ]);
  const accMap = {};
  for (const a of (acc || [])) accMap[a.username] = a;
  const cap = 400, per = 30;
  const total = Number(usage?.total || 0);
  const card = $('#usage-card'); clear(card);
  card.append(
    el('div', { class: 'usage-row' }, el('span', { text: 'المزود' }), el('span', { text: 'Cloudflare Workers AI — خطة مجانية (10,000 Neurons/يوم)' })),
    el('div', { class: 'usage-row' }, el('span', { text: 'سقف التطبيق اليومي' }), el('span', { text: cap + ' رسالة (حد أقصى ' + per + ' لكل حساب)' })),
    el('div', { class: 'usage-row' }, el('span', { text: 'المستهلك النهاردة' }), el('span', { text: String(total) })),
    el('div', { class: 'usage-row' }, el('span', { text: 'الفاضل' }), el('span', { text: String(Math.max(0, cap - total)) })),
    el('div', { class: 'usage-row' }, el('span', { text: 'التجديد' }), el('span', { text: 'بكرة 12:00 ص بتوقيت القاهرة' }))
  );
  const list = $('#bot-list'); clear(list);
  for (const b of (bots || [])) {
    const online = presence.online.has(b.username) ? 'online' : '';
    list.append(el('li', { class: 'bot-item' },
      el('div', {},
        el('div', { class: 'b-name' }, b.display_name, el('span', { class: 'presence-dot ' + (presence.online.size ? '' : '') })),
        el('div', { class: 'b-role', text: b.role })),
      el('div', { class: 'b-meta' },
        el('div', { text: 'النهاردة: ' + b.sent_today }),
        el('div', { text: accMap[b.username] ? ('دقة: ' + accMap[b.username].passed_count + '/' + accMap[b.username].total) : 'دقة: —' }),
        el('div', { text: b.enabled ? 'شغال' : 'موقوف' })),
      el('button', {
        class: 'switch' + (b.enabled ? ' on' : ''), title: b.enabled ? 'إيقاف' : 'تشغيل',
        onclick: async (e) => {
          const btn = e.currentTarget;
          await sb.rpc('admin_set_bot', { p_username: b.username, p_enabled: !b.enabled });
          await loadAdmin();
        }
      })
    ));
  }
  const lg = $('#send-log'); clear(lg);
  if (!log || !log.length) lg.append(el('li', { class: 'log-item', text: 'مفيش رسايل من البوتات لسه.' }));
  for (const r of (log || [])) {
    lg.append(el('li', { class: 'log-item' },
      el('div', { class: 'l-top' }, el('span', { text: r.display_name }), el('span', { text: fmtShort(r.sent_at) })),
      el('div', { text: (r.body || ('[' + r.kind + ']')).slice(0, 140) }),
      el('div', { class: 'l-top' }, el('span', { text: r.conv_title }), el('span', { text: r.kind }))));
  }
}
$('#btn-bots-all-off').addEventListener('click', async () => { await sb.rpc('admin_set_all_bots', { p_enabled: false }); await loadAdmin(); toast('كل البوتات اتوقفت'); });
$('#btn-bots-all-on').addEventListener('click', async () => { await sb.rpc('admin_set_all_bots', { p_enabled: true }); await loadAdmin(); toast('كل البوتات اشتغلت'); });

/* ---------- pwa ---------- */
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

/* ---------- resync on focus / visibility / reconnect ---------- */
document.addEventListener('visibilitychange', () => { if (!document.hidden) resyncActive(); });
window.addEventListener('focus', () => { resyncActive(); });
window.addEventListener('online', () => { resyncActive(true); });

/* ---------- boot ---------- */
async function openConvFromUrl() {
  try {
    const want = new URLSearchParams(location.search).get('conv');
    if (!want) return;
    const conv = (state.convs || []).find(c => c.id === want);
    if (conv) { await openConversation(conv); history.replaceState(null, '', location.pathname); }
  } catch (e) {}
}

(async function init() {
  const { data: { session } } = await sb.auth.getSession();
  if (session) { await afterLogin(); await openConvFromUrl(); return; }
  let seen = null;
  try { seen = localStorage.getItem('ingaz-seen-user'); } catch (e) {}
  showAuth(seen ? 'انتهت الجلسة — سجّل دخول تاني' : '');
  sb.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT' && state.me) { state.me = null; showAuth('انتهت الجلسة — سجّل دخول تاني'); }
  });
})();

})();
