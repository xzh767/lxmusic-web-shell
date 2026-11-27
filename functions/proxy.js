// Netlify Function — CORS proxy
// Auto-mounted at /.netlify/functions/proxy by netlify.toml
// See proxy/README.md for details.

const ALLOWED_HOSTS = new Set([
  'interface.music.163.com', 'music.163.com',
  'u.y.qq.com', 'c.y.qq.com',
  'songsearch.kugou.com', 'mplayer.kugou.com', 'krcs.kugou.com',
  'www2.kugou.kugou.com',
  'mobilecdnbj.kugou.com',  // kg leaderboard (api/v3/rank/song, plain GET)
  'www.kugou.com',
  'lyrics.kugou.com',          // kg lyric (two-step search + download)
  'media.store.kugou.com',     // kg per-song cover (POST, KG-RC/KG-THash)
  'www.kuwo.cn', 'search.kuwo.cn',
  'wapi.kuwo.cn', 'm.kuwo.cn', // kw: m.kuwo.cn = lyric (songinfoandlrc)
  'mobileinterfaces.kuwo.cn',
  'nplserver.kuwo.cn',        // kw by-ID playlist (pl.svc getlistinfo)
  'kbangserver.kuwo.cn',      // kw leaderboard (ksong.s type=bang, plain GET)
  'app.c.nf.migu.cn', 'cscs.migu.cn',
  'c.musicapp.migu.cn',       // mg: playlist info + lyric resourceinfo (MIGUM2/3)
  'd.musicapp.migu.cn',       // mg lyric CDN (best-effort; CN-only, may be unreachable from US)
  'jadeite.migu.cn',  // Migu v3 search API (signed)
  'music-ammo-api-gateway.xlz767.dpdns.org', // built-in public demo gateway (开箱即用)
]);

// A deployer can point the proxy at their OWN ammo gateway via the AMMO_BASE env var;
// its host is allowlisted at runtime. The built-in demo host above is already permitted.
if (process.env.AMMO_BASE) {
  try { ALLOWED_HOSTS.add(new URL(process.env.AMMO_BASE).hostname); } catch { /* ignore */ }
}

// Per-host default headers — some platforms gatekeep by Referer/User-Agent.
const DEFAULT_HEADERS = {
  'music.163.com':              { Referer: 'https://music.163.com/' },
  'interface.music.163.com':    { Referer: 'https://music.163.com/', Cookie: 'os=pc; music_id=; appver=1.2.98; osver=PC' },
  'c.y.qq.com':                 { Referer: 'https://y.qq.com/', 'User-Agent': 'Mozilla/5.0' },
  'u.y.qq.com':                 { Referer: 'https://y.qq.com/', 'User-Agent': 'Mozilla/5.0' },
  'www.kuwo.cn':                { Referer: 'https://www.kuwo.cn/' },
  'search.kuwo.cn':             { Referer: 'https://www.kuwo.cn/' },
  'wapi.kuwo.cn':               { Referer: 'https://www.kuwo.cn/' },
  'm.kuwo.cn':                  { Referer: 'https://m.kuwo.cn/' },
  'nplserver.kuwo.cn':          { Referer: 'https://www.kuwo.cn/' },
  'www2.kugou.kugou.com':       { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.kugou.com/' },
  'songsearch.kugou.com':       { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.kugou.com/' },
  'lyrics.kugou.com':           { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.kugou.com/' },
  'mobilecdnbj.kugou.com':      { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.kugou.com/' },
  'kbangserver.kuwo.cn':        { Referer: 'https://www.kuwo.cn/' },
  'app.c.nf.migu.cn':           { Referer: 'https://music.migu.cn/' },
  'c.musicapp.migu.cn':         { Referer: 'https://music.migu.cn/' },
  'd.musicapp.migu.cn':         { Referer: 'https://music.migu.cn/' },
  'jadeite.migu.cn':            { Referer: 'https://music.migu.cn/' },
};

async function proxyRequest(event, context) {
  // CORS preflight: the browser sends OPTIONS with Access-Control-Request-* when the
  // caller (a CN proxy override, or same-origin PWA) uses custom headers (kg cover POST
  // sends KG-RC/KG-THash; migu search sends sign/deviceId/...). Answer it directly so
  // cross-origin requests that carry custom headers actually go through.
  if (event.httpMethod === 'OPTIONS') {
    return {
      statusCode: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Max-Age': '86400',
      },
      body: '',
    };
  }

  const url = new URL(event.rawUrl || `http://local${event.path}`);
  let targetUrl = url.searchParams.get('url');

  // Path-based fallback: /.netlify/functions/proxy/<encoded_url>
  if (!targetUrl) {
    const parts = url.pathname.split('/').filter(Boolean);
    const proxyIdx = parts.indexOf('proxy');
    if (proxyIdx !== -1 && parts.length > proxyIdx + 1) {
      targetUrl = decodeURIComponent(parts.slice(proxyIdx + 1).join('/'));
    }
  }

  if (!targetUrl) {
    return { statusCode: 400, body: JSON.stringify({ error: 'Missing target URL' }) };
  }

  let parsed;
  try { parsed = new URL(targetUrl); } catch {
    return { statusCode: 400, body: JSON.stringify({ error: 'Invalid target URL' }) };
  }

  if (!ALLOWED_HOSTS.has(parsed.hostname)) {
    return { statusCode: 403, body: JSON.stringify({ error: `Host ${parsed.hostname} blocked` }) };
  }

  try {
    const hostDefaults = DEFAULT_HEADERS[parsed.hostname] || {};
    const resp = await fetch(targetUrl, {
      method: event.httpMethod,
      headers: { ...hostDefaults, ...event.headers, host: parsed.hostname },
      body: event.httpMethod === 'POST' ? event.body : undefined,
    });
    const body = await resp.text();
    return {
      statusCode: resp.status,
      headers: {
        'Content-Type': resp.headers.get('content-type') || 'application/json',
        'Access-Control-Allow-Origin': '*',
      },
      body,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { statusCode: 502, body: JSON.stringify({ error: `Upstream: ${msg}` }) };
  }
}

exports.handler = proxyRequest;
