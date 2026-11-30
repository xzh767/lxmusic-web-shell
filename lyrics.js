/*
 * LX Music Web Shell — lyrics panel.
 *
 * Fetches LRC text from the gateway lyric API, parses it, highlights the
 * current line while playing and lets the user click a line to seek.
 */
(() => {
  'use strict';

  const AMMO_BASE = (window.LX_CONFIG && window.LX_CONFIG.ammoBase) || '';
  const LX_APP = window.LX_APP;
  const $ = (id) => LX_APP ? LX_APP.$(id) : document.getElementById(id);

  /* ── Auto-detecting edge proxy (zero-config) ──────────────────────────────
   * window.__LX_PROXY__ is set by proxy/auto-proxy.js / views.js, which load
   * AFTER this module. So read it lazily at call time, not at module load.
   */
  const getProxy = () => window.__LX_PROXY__ || null;

  const state = { lines: [], activeIndex: -1, url: '', currentSongKey: '' };
  let bigtop = false; // 大屏模式：歌词以大字号在屏幕顶部滚动（setBigtop 切换）
  function esc(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }

  /** Parse lyric text into [{time, text}].
   *  Supports two formats:
   *    1. Standard LRC: [mm:ss.xx]text or [mm:ss:xx]text
   *    2. NetEase JSON Lines: {"t":ms,"c":[{tx:"text"},...]} per line
   */
  function parseLrc(raw) {
    const text = String(raw || '').trim();
    if (!text) return [];

    // Detect JSON format (first non-empty line starts with '{')
    const firstLine = text.split(/\r?\n/).find(l => l.trim());
    if (firstLine && firstLine.startsWith('{')) {
      return parseJsonLyrics(text);
    }
    return parseLrcStandard(text);
  }

  function parseLrcStandard(text) {
    const lines = [];
    const tagRe = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
    for (const rawLine of text.split(/\r?\n/)) {
      tagRe.lastIndex = 0;
      const stamps = [];
      let match;
      while ((match = tagRe.exec(rawLine)) !== null) {
        const minutes = Number(match[1]);
        const seconds = Number(match[2]);
        const frac = match[3] ? Number(match[3].padEnd(3, '0')) / 1000 : 0;
        stamps.push(minutes * 60 + seconds + frac);
      }
      if (!stamps.length) continue;
      const content = rawLine.replace(tagRe, '').trim();
      for (const time of stamps) lines.push({ time, text: content });
    }
    lines.sort((a, b) => a.time - b.time);
    return lines;
  }

  function parseJsonLyrics(text) {
    const lines = [];
    for (const rawLine of text.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed || !trimmed.startsWith('{')) continue;
      try {
        const obj = JSON.parse(trimmed);
        const timeSec = (obj.t || 0) / 1000;
        const texts = (obj.c || [])
          .map(item => item.tx || '')
          .filter(Boolean)
          .join('');
        if (texts) lines.push({ time: timeSec, text: texts });
      } catch { /* skip malformed lines */ }
    }
    lines.sort((a, b) => a.time - b.time);
    return lines;
  }

  /* ══ Native lyric helpers (ammo-free, ported from lx-music-desktop) ═══ */

  /** Fetch a native upstream URL through the edge proxy. Returns parsed JSON or {__raw}. */
  async function proxyGetNative(targetUrl, extraHeaders) {
    const base = getProxy() ? await getProxy().resolve() : null;
    if (!base) throw new Error('no edge proxy detected');
    const url = `${base}/${encodeURIComponent(targetUrl)}`;
    const opts = { cache: 'no-store' };
    if (extraHeaders) opts.headers = extraHeaders;
    const resp = await fetch(url, opts);
    if (!resp.ok) throw new Error(`proxy HTTP ${resp.status}`);
    const text = await resp.text();
    try { return JSON.parse(text); } catch { return { __raw: text }; }
  }

  function base64ToUtf8(b64) {
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder('utf-8').decode(bytes);
  }

  /** tx lyric field: base64-plain LRC (primary) or QRC hex (fallback via 3DES). */
  async function decodeTxLyricField(field) {
    if (!field) return '';
    const C = window.LX_CRYPTO;
    if (C && /^[0-9a-f]{4,}$/i.test(field)) {
      try { const out = await C.decodeQrc(field); if (out) return out; } catch { /* fall through */ }
    }
    try { return base64ToUtf8(field); } catch { return ''; }
  }

  /** kw lyric: data.lrclist[] → [mm:ss]line LRC. */
  function buildKwLrc(lrclist) {
    if (!Array.isArray(lrclist) || !lrclist.length) return '';
    const fmt = (sec) => {
      const s = Number(sec) || 0;
      const m = String(Math.floor(s / 60)).padStart(2, '0');
      const ss = String(Math.floor(s % 60)).padStart(2, '0');
      return `[${m}:${ss}]`;
    };
    return lrclist.map((o) => fmt(o.time) + (o.lineLyric || '')).join('\n');
  }

  /** kg lyric: two-step search+download (KRC → decode via XOR+zlib, LRC → plain). */
  async function nativeKgLyric(song) {
    const C = window.LX_CRYPTO;
    const hdr = { 'KG-RC': '1', 'KG-THash': 'expand_search_manager.cpp:852736169:451', 'User-Agent': 'KuGou2012-9020-ExpandSearchManager' };
    const name = encodeURIComponent(song.name || '');
    const hash = encodeURIComponent(song.hash || '');
    const dur = song.duration || 0;
    const s1 = await proxyGetNative(
      `http://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=${name}&hash=${hash}&timelength=${dur}&lrctxt=1`, hdr);
    const cand = (s1?.body?.candidates || [])[0];
    if (!cand) return '';
    const fmt = (cand.krctype == 1 && cand.contenttype != 1) ? 'krc' : 'lrc';
    const d1 = await proxyGetNative(
      `http://lyrics.kugou.com/download?ver=1&client=pc&id=${cand.id}&accesskey=${encodeURIComponent(cand.accesskey)}&fmt=${fmt}&charset=utf8`, hdr);
    const content = d1?.body?.content || '';
    if (!content) return '';
    if (fmt === 'krc' && C) { const dec = await C.decodeKrc(content); if (dec) return dec; }
    return content;
  }

  /** mg lyric: song.lrcUrl / mrcUrl (MRC → TEA decode; lrc → plain). Best-effort. */
  async function nativeMgLyric(song) {
    const C = window.LX_CRYPTO;
    const url = song.mrcUrl || song.lrcUrl || '';
    if (!url) return '';
    const raw = await proxyGetNative(url, { Referer: 'https://music.migu.cn/' });
    const text = (typeof raw === 'string') ? raw : (raw.__raw ?? (raw.data && typeof raw.data === 'string' ? raw.data : JSON.stringify(raw)));
    if (!text) return '';
    if ((song.mrcUrl || (/^[0-9a-f]+$/i.test(text.trim()) && C))) {
      const dec = C ? C.decryptMrc(text) : '';
      if (dec) return dec;
    }
    return text;
  }

  /** Native lyric for one platform, fetched through the edge proxy. Returns LRC text or '' . */
  async function nativeLyricViaProxy(source, id, song) {
    if (source === 'wy') {
      const raw = await proxyGetNative(`https://music.163.com/api/song/lyric?id=${id}&lv=1&kv=-1&tv=0`);
      return parseDirectLyric(raw.__raw !== undefined ? raw.__raw : JSON.stringify(raw), 'wy');
    }
    if (source === 'tx') {
      const raw = await proxyGetNative(
        `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${id}&g_tk=5381&loginUin=0&hostUin=0&format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq`,
        { Referer: 'https://y.qq.com/' });
      // fcg_query_lyric_new returns top-level `lyric` (base64-plain or QRC hex), `translrc`, `romalrc`.
      const field = raw?.lyric || raw?.translrc || raw?.data?.lyric || '';
      return decodeTxLyricField(field);
    }
    if (source === 'kw') {
      const raw = await proxyGetNative(`http://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=${id}`, { Referer: 'https://m.kuwo.cn/' });
      return buildKwLrc(raw?.data?.lrclist || []);
    }
    if (source === 'kg') {
      return nativeKgLyric(song || {});
    }
    if (source === 'mg') {
      return nativeMgLyric(song || {});
    }
    return '';
  }

  /** Fetch LRC text using 3-tier architecture: direct → native proxy → Ammo fallback. */
  async function fetchLyric(source, id, song) {
    // ── Tier 1: browser direct (wy/tx; CORS may allow) ────────────────────
    try {
      const urls = {
        wy: `https://music.163.com/api/song/lyric?id=${id}&lv=1`,
        tx: `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${id}&g_tk=5381&format=json`,
      };
      const directUrl = urls[source];
      if (directUrl) {
        const resp = await fetch(directUrl, { cache: 'no-store' });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const raw = await resp.text();
        if (source === 'tx') {
          let j; try { j = JSON.parse(raw); } catch {}
          const out = await decodeTxLyricField(j?.lyric || j?.translrc || j?.data?.lyric || '');
          if (out) return out;
        } else {
          const out = parseDirectLyric(raw, source);
          if (out) return out;
        }
      }
    } catch (err) {
      console.info(`%c[LX lyric] 直连失败 ${source} (${err.message})`, 'color:#89ddff');
    }

    // ── Tier 2: native upstream via edge proxy (ammo-free) ────────────────
    if (getProxy()) {
      try {
        console.log(`%c[LX lyric] 原生代理获取 ${source}/${id}`, 'color:#e0af68');
        const out = await nativeLyricViaProxy(source, id, song);
        if (out && out.trim()) {
          console.log(`%c[LX lyric] 原生代理成功 ${source}/${id} (${out.length} 字符)`, 'color:#7aa2ff');
          return out;
        }
        console.warn(`%c[LX lyric] 原生代理返回空，回退 Ammo ${source}`, 'color:#ff9f43');
      } catch (err) {
        console.warn(`%c[LX lyric] 原生代理失败 ${source} (${err.message})`, 'color:#ff5d73');
      }
    }

    // ── Tier 3: Ammo gateway (last resort) ──────────────────────────────────
    try {
      console.log(`%c[LX lyric] 最终走 Ammo 网关 ${source}/${id}`, 'color:#c792ea');
      const url = `${AMMO_BASE}/api/lyric.php?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}`;
      const response = await fetch(url, { cache: 'no-store' });
      const data = await response.json().catch(() => null);
      if (!data?.ok) throw new Error(data?.message || '歌词暂不可用');
      return data.lyric || '';
    } catch (err) {
      throw new Error(`${source}: ${err.message}`);
    }
  }

  /** Parse platform-specific raw lyric response into normalised LRC string. */
  function parseDirectLyric(raw, source) {
    if (source === 'wy') {
      // NetEase returns JSON with lrc.line or lyric field
      let obj;
      try { obj = JSON.parse(raw); } catch { return raw; }
      return obj.lrc?.lyric || obj.klyric?.lyric || obj.lyric || '';
    }
    if (source === 'tx') {
      // QQ Music returns JSON-like string with lyric key
      let obj;
      try {
        // Strip potential callback wrapper: func({...})
        const jsonPart = raw.replace(/^\w+\(/, '').replace(/\);\s*$/, '');
        obj = JSON.parse(jsonPart);
      } catch { return raw; }
      return obj?.lyric?.lyric || obj?.lyric || '';
    }
    return raw;
  }

  /** Highlight the lyric line closest to currentTime.
   *  Only scrolls inside .pdLyricsContent — never affects parent scroll containers. */
  function highlight(currentTime) {
    if (!state.lines.length) return;
    let index = -1;
    for (let i = 0; i < state.lines.length; i += 1) {
      if (state.lines[i].time <= currentTime + 0.25) index = i;
      else break;
    }
    if (index === state.activeIndex) return;
    state.activeIndex = index;
    const box = $('pdLyricsContent');
    if (!box) return;
    // clear prev/active/next markers on all lines
    box.querySelectorAll('.lyric-line.active,.lyric-line.prev,.lyric-line.next')
      .forEach((el) => el.classList.remove('active', 'prev', 'next'));
    const el = box.querySelector(`.lyric-line[data-index="${index}"]`);
    if (el) {
      el.classList.add('active');
      if (bigtop) {
        const prev = box.querySelector(`.lyric-line[data-index="${index - 1}"]`);
        const next = box.querySelector(`.lyric-line[data-index="${index + 1}"]`);
        if (prev) prev.classList.add('prev');
        if (next) next.classList.add('next');
      }
      // Position the active line within the box. Normally centered; in bigtop mode
      // pin it near the TOP so the large lyric scrolls along the top of the screen
      // like mainstream music apps. getBoundingClientRect is robust to the box
      // being position:static (its offsetParent is <body>).
      const boxRect = box.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const elContentTop = (elRect.top - boxRect.top) + box.scrollTop;
      const lineHeight = el.offsetHeight || 36;
      const desiredScroll = bigtop
        ? Math.max(0, elContentTop - 8)
        : Math.max(0, elContentTop - box.clientHeight / 2 + lineHeight / 2);
      box.scrollTo({ top: desiredScroll, behavior: 'smooth' });
    }
  }

  function render(lines, title) {
    const box = $('pdLyricsContent');
    if (!box) return;
    $('pdTopTitle').textContent = title || '歌词';
    if (!lines.length) {
      box.innerHTML = '<div class="lyric-empty">暂无歌词</div>';
      return;
    }
    box.innerHTML = lines.map((line, index) => `
      <div class="lyric-line" data-index="${index}" data-time="${line.time}">
        ${esc(line.text || '♪')}
      </div>`).join('');
    box.querySelectorAll('.lyric-line').forEach((el) => {
      el.addEventListener('click', () => {
        const time = Number(el.dataset.time);
        const audio = $('audio');
        if (audio && Number.isFinite(time)) {
          audio.currentTime = time;
          audio.play().catch(() => {});
        }
      });
    });
    // Position the current line immediately (also sets prev/next markers in bigtop).
    const audio = $('audio');
    if (lines.length && audio) highlight(audio.currentTime || 0);
  }

  /** Toggle 大屏模式：加/去 #playerDetail.bigtop，并按新模式重新定位当前歌词行。 */
  function setBigtop(on) {
    bigtop = !!on;
    const pd = $('playerDetail');
    if (pd) pd.classList.toggle('bigtop', bigtop);
    const audio = $('audio');
    if (audio && state.lines.length) {
      state.activeIndex = -1; // force re-evaluation under the new layout
      highlight(audio.currentTime || 0);
    }
  }

  function open() {
    const pd = $('playerDetail');
    if (!pd) return;
    pd.classList.add('active');
    pd.removeAttribute('aria-hidden');
  }

  function close() {
    const pd = $('playerDetail');
    if (!pd) return;
    pd.classList.remove('active');
    pd.setAttribute('aria-hidden', 'true');
  }

  function isOpen() {
    const pd = $('playerDetail');
    return pd?.classList.contains('active');
  }

  /**
   * Load lyrics for the given song; source/id come from the app layer.
   * autoOpen=false keeps the panel closed (used when a track starts playing).
   */
  async function load(source, id, title, autoOpen = true, song = null) {
    const key = `${source}:${id}`;
    if (key === state.currentSongKey) {
      if (autoOpen) open();
      return;
    }
    state.currentSongKey = key;
    state.lines = [];
    state.activeIndex = -1;
    if (autoOpen) open();
    render([], title || '加载中…');
    try {
      const raw = await fetchLyric(source, id, song);
      state.lines = parseLrc(raw);
      console.log(`%c[LX lyric] 解析出 ${state.lines.length} 行`, 'color:#e0af68');
      render(state.lines, title);
    } catch (error) {
      console.warn('[歌词] 读取失败', error);
      render([], title);
      const box = $('pdLyricsContent');
      if (box) box.innerHTML = `<div class="lyric-empty">${esc(error.message || '歌词不可用')}</div>`;
    }
  }

  function init() {
    $('pdBackBtn')?.addEventListener('click', close);
    $('playerDetail')?.addEventListener('click', (event) => {
      if (event.target === $('playerDetail')) close();
    });
    const audio = $('audio');
    if (audio) {
      audio.addEventListener('timeupdate', () => {
        if (isOpen()) highlight(audio.currentTime);
      });
    }
  }

  window.LX_LYRICS = { load, open, close, isOpen, parseLrc, setBigtop };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
