/* Per-song cover resolver for platforms whose search/playlist responses carry no
   usable image — follows the original lx-music-desktop music-sdk approach:
   - kg (kugou): POST http://media.store.kugou.com/v1/get_res_privilege
                 (KG-RC / KG-THash custom headers + hash + albumId) → imge.kugou.com URL.
                 (song_search_v2 sets img:null — the original app fetches covers separately.)
   - mg (migu):  POST https://c.musicapp.migu.cn/MIGUM2.0/v1.0/content/resourceinfo.do
                 (batch resourceId) → image field.
   - kw:         relies on the native `web_albumpic_short` → n.mstatic.cn/album/ (done in
                 normalizeSong); no separate fetch here.
   All fetched through the edge proxy (window.__LX_PROXY__) because the browser can't hit
   these cross-origin. Results are memoised so re-renders don't refetch. */
(function () {
  if (window.LX_COVER) return;
  const mem = new Map(); // "source|id" -> url (or "" = no cover available)
  const inflight = new Map();
  const KG_THASH = 'expand_search_manager.cpp:852736169:451';

  async function proxyFetch(targetUrl, opts) {
    const base = await (window.__LX_PROXY__ ? window.__LX_PROXY__.resolve() : null);
    if (!base) throw new Error('no proxy');
    const url = base + '/' + encodeURIComponent(targetUrl);
    const resp = await fetch(url, Object.assign({ cache: 'no-store' }, opts || {}));
    if (!resp.ok) throw new Error('proxy HTTP ' + resp.status);
    const text = await resp.text();
    try { return JSON.parse(text); } catch { return { __raw: text }; }
  }

  // kugou: the cover needs the 32-hex FileHash + albumId. From search (native) `hash` is
  // set; from the ammo gateway the hash lives in `id` (also 32-hex).
  async function kgCover(song) {
    let hash = song.hash || '';
    if (!hash && typeof song.id === 'string' && /^[0-9A-F]{32}$/i.test(song.id)) hash = song.id;
    if (!hash) return '';
    const body = JSON.stringify({
      appid: 1001, area_code: '1', behavior: 'play', clientver: '9020',
      need_hash_offset: 1, relate: 1,
      resource: [{
        album_audio_id: String(song.songId || ''),
        album_id: String(song.albumId || ''),
        hash, id: 0, name: 'cover', type: 'audio',
      }],
      token: '', userid: 2626431536, vip: 1,
    });
    const d = await proxyFetch('http://media.store.kugou.com/v1/get_res_privilege', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'KG-RC': '1', 'KG-THash': KG_THASH },
      body,
    });
    const info = (d.data && d.data[0] && d.data[0].info) || {};
    let img = info.image || '';
    const sz = info.imgsize && info.imgsize[0];
    if (img && sz) img = img.replace('{size}', String(sz));
    return img.replace(/^http:\/\//i, 'https://');
  }

  // migu: batch resourceinfo. `contentId`/`songId` is the resource id.
  async function mgCover(song) {
    const rid = String(song.contentId || song.id || '');
    if (!rid) return '';
    const d = await proxyFetch(
      'https://c.musicapp.migu.cn/MIGUM2.0/v1.0/content/resourceinfo.do?resourceType=2',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'resourceId=' + encodeURIComponent(rid),
      },
    );
    const first = (Array.isArray(d.resource) ? d.resource[0] : d.resource) || (Array.isArray(d) ? d[0] : d) || {};
    const img = first.image || first.albumImage || first.img || first.coverUrl || '';
    return String(img).replace(/^http:\/\//i, 'https://');
  }

  function resolve(source, song) {
    if (!song) return Promise.resolve('');
    const key = source + '|' + song.id;
    if (mem.has(key)) return Promise.resolve(mem.get(key));
    if (inflight.has(key)) return inflight.get(key);
    const p = (async () => {
      let url = '';
      try {
        if (source === 'kg') url = await kgCover(song);
        else if (source === 'mg') url = await mgCover(song);
      } catch { url = ''; }
      url = url || song.picture || ''; // fall back to any known picture
      mem.set(key, url);
      inflight.delete(key);
      return url;
    })();
    inflight.set(key, p);
    return p;
  }

  window.LX_COVER = { resolve };
})();
