/* lx-music (.lxmc) 导入/导出 —— 让 lx-music-desktop 用户无缝迁移歌单。
 *
 * 参考原项目 lyswhut/lx-music-desktop 源码：
 *   - src/common/utils/nodejs.ts   saveLxConfigFile/readLxConfigFile → .lxmc = gzip(JSON)（也接受明文 .json）
 *   - src/renderer/views/List/MyList/useShare.ts  导出 { type:'playListPart_v2', data:{ ...listInfo, list:[music] } }
 *   - src/common/types/{music,list,config_files}.d.ts  数据结构（LX.Music.MusicInfo / UserListInfoFull / MyListInfoPart）
 *
 * 本模块纯映射函数可在 node 里单测（window.LX_LXMC），浏览器专属的 gzip/下载做了守卫。
 */
(() => {
  'use strict';

  /* ── 纯映射（node 可测） ───────────────────────────────────────────── */

  // 我的 song → lx-music MusicInfo
  function songToItem(s) {
    const src = s.source || '';
    const id = String(s.id ?? s.songId ?? '');
    const item = {
      id,
      source: src,
      name: s.name || '未知歌曲',
      singer: s.artist || '未知歌手',
      interval: s.duration ? mmss(s.duration) : null,
      meta: { songId: id, albumName: s.album || '', picUrl: s.picture || s.picUrl || '' },
    };
    if (src === 'kw') item.meta.hash = s.hash || '';
    if (src === 'tx') { item.meta.strMediaMid = s.strMediaMid || id; item.meta.albumMid = s.albumMid || ''; }
    if (src === 'mg') { item.meta.copyrightId = s.contentId || id; item.meta.lrcUrl = s.lrcUrl || ''; item.meta.mrcUrl = s.mrcUrl || ''; }
    if (Array.isArray(s.qualities) && s.qualities.length) item.meta.qualitys = s.qualities;
    return item;
  }

  // lx-music MusicInfo → normalizeSong 可识别的 raw（交给 A.normalizeSong）
  function itemToSong(m) {
    const meta = m && m.meta ? m.meta : {};
    const id = String(m.id ?? meta.songId ?? meta.copyrightId ?? meta.strMediaMid ?? '');
    return {
      source: m.source || '',
      id,
      name: m.name || '未知歌曲',
      singer: m.singer || '未知歌手',
      album: meta.albumName || '',
      picUrl: meta.picUrl || '',
      duration: ss2num(m.interval) || 0,
      songId: meta.songId ?? id,
      strMediaMid: meta.strMediaMid || '',
      hash: meta.hash || '',
      contentId: meta.copyrightId || '',
      lrcUrl: meta.lrcUrl || '',
      mrcUrl: meta.mrcUrl || '',
      qualities: Array.isArray(meta.qualitys) ? meta.qualitys : [],
    };
  }

  // 歌曲数组 → lxmc 文档对象（playListPart_v2）
  function toLxmcDoc(songs, meta) {
    meta = meta || {};
    return {
      type: 'playListPart_v2',
      data: {
        id: meta.id || 'lx-webshell',
        name: meta.name || 'lx-web-shell',
        source: meta.source || '',
        sourceListId: meta.sourceListId || '',
        locationUpdateTime: meta.locationUpdateTime == null ? null : meta.locationUpdateTime,
        list: (songs || []).map(songToItem),
      },
    };
  }

  // lx-music 有 meta 子对象；本壳自己的收藏 JSON 是扁平 song 对象（artist/album/picture）——透传给 normalizeSong
  function anyToSong(m) {
    return (m && typeof m === 'object' && m.meta && typeof m.meta === 'object' && !Array.isArray(m.meta)) ? itemToSong(m) : m;
  }

  // lxmc/JSON 文本（或已解析对象）→ { songs:[normalizeSong-raw], meta }
  function parseDoc(obj) {
    if (obj == null) throw new Error('空文件');
    if (typeof obj === 'string') obj = JSON.parse(obj);
    // 桌面端 v1.14 双重序列化修复
    if (typeof obj === 'string') obj = JSON.parse(obj);
    let list, meta = {};
    if (obj && obj.type && obj.data && Array.isArray(obj.data.list)) { list = obj.data.list; meta = obj.data; }
    else if (Array.isArray(obj)) { list = obj; meta = { name: '导入的歌单' }; }        // 本壳收藏 JSON（纯数组）
    else if (obj && Array.isArray(obj.list)) { list = obj.list; meta = obj; }
    else throw new Error('无法识别的 lxmc/JSON 结构');
    return { songs: list.map(anyToSong).filter((s) => s && (s.id || s.songId || s.musicid || (s.meta && s.meta.songId))), meta };
  }

  function mmss(sec) {
    sec = Number(sec) || 0;
    const m = Math.floor(sec / 60); const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  function ss2num(interval) {
    if (!interval) return 0;
    if (typeof interval === 'number') return interval;
    const m = String(interval).match(/^(\d+):(\d+)/);
    return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
  }

  /* ── 浏览器专属（gzip / 下载；node 下守卫） ─────────────────────────── */

  async function gzipText(str) {
    if (typeof CompressionStream === 'undefined') return null; // 调用方降级为 .json
    const cs = new CompressionStream('gzip');
    const st = new Blob([new TextEncoder().encode(str)]).stream().pipeThrough(cs);
    return new Response(st).arrayBuffer();
  }
  async function gunzipBuf(ab) {
    if (typeof DecompressionStream === 'undefined') throw new Error('浏览器不支持 gzip 解压（请改用 .json）');
    const ds = new DecompressionStream('gzip');
    const st = new Blob([ab]).stream().pipeThrough(ds);
    return new Response(st).text();
  }
  function isGzip(ab) { const b = new Uint8Array(ab); return b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b; }

  // File（.lxmc/.json）→ { songs, meta }
  async function parseFile(file) {
    const ab = await file.arrayBuffer();
    const text = isGzip(ab) ? await gunzipBuf(ab) : new TextDecoder().decode(ab);
    return parseDoc(text);
  }

  // 歌曲 + meta → 下载 .lxmc（gzip）；不支持 CompressionStream 则降级 .json。返回实际扩展名。
  async function exportFile(songs, meta, baseName) {
    const doc = toLxmcDoc(songs, meta);
    const json = JSON.stringify(doc);
    const gz = await gzipText(json);
    let blob, ext;
    if (gz) { blob = new Blob([gz], { type: 'application/gzip' }); ext = 'lxmc'; }
    else { blob = new Blob([json], { type: 'application/json' }); ext = 'json'; }
    const a = document.createElement('a');
    const url = URL.createObjectURL(blob);
    a.href = url;
    a.download = (baseName || 'lx-playlist').replace(/\.(lxmc|json)$/, '') + '.' + ext;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return ext;
  }

  window.LX_LXMC = { songToItem, itemToSong, anyToSong, toLxmcDoc, parseDoc, parseFile, exportFile, gzipText, gunzipBuf, isGzip, mmss, ss2num };
})();
