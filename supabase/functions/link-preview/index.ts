// INGAZ Chat - link preview with SSRF protection (0.7.0)
// POST {url} -> {url,title,description,image,site} ; cached in public.link_previews
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const SB_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const MAX_BYTES = 200 * 1024;
const TIMEOUT_MS = 3000;
const MAX_REDIRECTS = 2;

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), {
  status: s, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' },
});

const isPrivateIp = (ip: string) => {
  if (!ip) return true;
  if (ip.includes(':')) { // ipv6
    const low = ip.toLowerCase();
    return low === '::1' || low.startsWith('fc') || low.startsWith('fd') || low.startsWith('fe80') || low === '::';
  }
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some(n => isNaN(n))) return true;
  const [a, b] = p;
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
};

async function hostAllowed(host: string) {
  const h = host.toLowerCase();
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost')) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':')) return !isPrivateIp(h);
  try {
    const v4 = await Deno.resolveDns(h, 'A').catch(() => []);
    const v6 = await Deno.resolveDns(h, 'AAAA').catch(() => []);
    const ips = [...v4, ...v6];
    if (!ips.length) return false;
    return ips.every(ip => !isPrivateIp(ip));
  } catch { return false; }
}

async function fetchLimited(u: string, redirects = 0): Promise<{ html: string; finalUrl: string } | null> {
  const url = new URL(u);
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  if (!(await hostAllowed(url.hostname))) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url.toString(), {
      redirect: 'manual', signal: ctrl.signal,
      headers: { 'User-Agent': 'IngazChatBot/1.0 (+link preview)', 'Accept': 'text/html,application/xhtml+xml' },
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc || redirects >= MAX_REDIRECTS) return null;
      return await fetchLimited(new URL(loc, url).toString(), redirects + 1);
    }
    if (!res.ok) return null;
    const ctype = res.headers.get('content-type') || '';
    if (!ctype.includes('text/html')) return null;
    const reader = res.body?.getReader();
    if (!reader) return null;
    let received = 0;
    const chunks: Uint8Array[] = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        received += value.length;
        chunks.push(value);
        if (received > MAX_BYTES) { try { await reader.cancel(); } catch {} break; }
      }
    }
    const buf = new Uint8Array(received > MAX_BYTES ? MAX_BYTES : received);
    let off = 0;
    for (const c of chunks) { const take = Math.min(c.length, buf.length - off); buf.set(c.subarray(0, take), off); off += take; if (off >= buf.length) break; }
    return { html: new TextDecoder('utf-8', { fatal: false }).decode(buf), finalUrl: url.toString() };
  } catch { return null; } finally { clearTimeout(timer); }
}

const meta = (html: string, names: string[]) => {
  for (const n of names) {
    const re = new RegExp('<meta[^>]+(?:property|name)=["\']' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '["\'][^>]*content=["\']([^"\']*)["\']', 'i');
    const m = html.match(re);
    if (m && m[1]) return m[1].trim();
    const re2 = new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:property|name)=["\']' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '["\']', 'i');
    const m2 = html.match(re2);
    if (m2 && m2[1]) return m2[1].trim();
  }
  return '';
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' } });
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  let payload: any = {};
  try { payload = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
  const raw = String(payload.url || '').trim();
  if (!/^https?:\/\//i.test(raw)) return json({ error: 'url required' }, 400);

  let url: URL;
  try { url = new URL(raw); } catch { return json({ error: 'bad url' }, 400); }
  const key = url.toString();

  const sb = createClient(SB_URL, SERVICE_KEY, { auth: { persistSession: false } });
  const { data: cached } = await sb.from('link_previews').select('*').eq('url', key).maybeSingle();
  if (cached) {
    if (cached.failed) return json({ url: key, title: '', description: '', image: '', site: url.hostname, cached: true });
    return json({ url: key, title: cached.title, description: cached.description, image: cached.image, site: cached.site, cached: true });
  }

  const page = await fetchLimited(key);
  if (!page) {
    await sb.from('link_previews').upsert({ url: key, title: '', description: '', image: '', site: url.hostname, failed: true, fetched_at: new Date().toISOString() });
    return json({ url: key, title: '', description: '', image: '', site: url.hostname, failed: true });
  }
  const title = meta(page.html, ['og:title', 'twitter:title']) || (page.html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] || '').trim();
  const description = meta(page.html, ['og:description', 'twitter:description', 'description']);
  let image = meta(page.html, ['og:image', 'twitter:image']);
  if (image && !/^https?:\/\//i.test(image)) { try { image = new URL(image, page.finalUrl).toString(); } catch { image = ''; } }
  const row = { url: key, title: title.slice(0, 200), description: description.slice(0, 400), image: image.slice(0, 500), site: url.hostname, failed: false, fetched_at: new Date().toISOString() };
  await sb.from('link_previews').upsert(row);
  return json({ url: key, title: row.title, description: row.description, image: row.image, site: row.site });
});
