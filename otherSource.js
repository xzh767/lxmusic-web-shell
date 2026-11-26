/*
 * LX Music Web Shell — 自动换源（跨源/跨平台）
 *
 * 移植自 lyswhut/lx-music-desktop 的换源实现（原样保留其匹配算法）：
 *   - src/renderer/utils/musicSdk/index.js      searchMusic + findMusic（跨平台搜索 + 严格度分级匹配）
 *   - src/renderer/utils/musicSdk/versionChars.ts 版本标记词表（伴奏/现场/翻唱/混音…）
 *   - src/renderer/core/music/utils.ts          getOtherSource（15s 超时 + 缓存）+ getMusicUrl 的换源回退链
 *   - src/common/types/app_setting.d.ts         download.isUseOtherSource（换源开关语义）
 *
 * 原项目匹配逻辑（逐条对照移植，勿改语义）：
 *   1. 在「当前源以外的所有平台」并行搜索 "歌名 歌手"（各取前 25 条）。
 *   2. 归一化：filterStr 去空白标点 + 小写；多歌手按 localeCompare 排序对齐；时长转秒。
 *   3. 每平台三级筛选：歌名精确+歌手包含 → 歌手精确+歌名包含 → 专辑精确+歌手+歌名（均要求时长 ±5s）。
 *   4. 版本标记（live/伴奏/remix/钢琴…）必须两边一致，防止「原曲 vs Live vs 伴奏」错配。
 *   5. 全局按严格度 9 级排序：(歌手+歌名+时长) → (歌名+歌手+专辑) → (歌手+歌名) → (歌名+时长)
 *      → (歌手+时长) → (时长) → (歌名) → (歌手) → (专辑)，其余殿后。
 *
 * 本壳的差异（有意收敛，不影响匹配语义）：
 *   - 搜索走 shell 的 searchPlatform（直连/代理/弹药网关三级），而非各平台 SDK。
 *   - 候选上限 6 个（原项目不设限），控制弹药网关请求数。
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'lx-shell-auto-switch-source';
  const CANDIDATE_CAP = 6;

  /* ── 版本标记词表：原样移植自 versionChars.ts ─────────────────────────── */
  const VERSION_CHARS = [
    // 伴奏 / 无人声
    'instrumental', 'inst', 'karaoke', 'backing track', 'minus one',
    'minus vocal', 'no vocal', 'off vocal', 'vocal removed',
    '伴奏', '伴唱', '卡拉ok', '纯音乐', '无人声', '去人声', '消音',
    'オフボーカル', 'インスト', '반주', '노래방',
    // 现场
    'live', 'concert', 'tour', 'festival', 'stage', 'session',
    '现场', '演唱会', '巡演', '音乐会', 'ライブ', '공연', '라이브',
    // 翻唱
    'cover', 'tribute', 'rendition', 'remake',
    '翻唱', '致敬', '改编', 'カバー', '커버',
    // 混音
    'remix', 'mix', 'club', 'dance', 'extended', 'house', 'edm', 'dj', 'dub', 'trap',
    '混音', '重混', '电音', 'リミックス', '리믹스',
    // 原声 / 不插电
    'acoustic', 'unplugged', 'stripped',
    '原声', '不插电', 'アコースティック', '어쿠스틱',
    // Demo
    'demo', '小样', '试听', 'デモ', '데모',
    // 速度变化
    'slowed', 'slowed reverb', 'sped up', 'speed up', 'nightcore',
    '慢速', '加速', '变速', 'ナイトコア',
    // 特殊乐器版
    'piano', 'guitar', 'orchestra', 'symphony', 'violin',
    '钢琴', '吉他', '管弦乐', '小提琴', 'ピアノ', 'ギター', '피아노', '기타',
  ];

  /* ── 归一化原语：原样移植自 findMusic 内部函数 ────────────────────────── */
  // filterStr：去空白与标点（原正则逐字保留），小写在调用方做
  const filterStr = (str) =>
    (typeof str === 'string' ? str : String(str || ''))
      .replace(/\s|'|\.|,|，|&|"|、|\(|\)|（|）|`|~|-|<|>|\||\/|\]|\[|!|！/g, '')
      .toLowerCase();

  // sortSingle：多歌手拆分（原 singersRxp 逐字保留）→ 排序 → 用「、」连接。
  // 注：shell 的多歌手是 'A / B'（normalizeSong 拼接）或 '、' 分隔；拆出后先 trim，
  // 与原版（歌手数组 String 强转，无空格）行为对齐，保证 'A / B' 与 'B、A' 归一一致。
  const singersRx = /、|&|;|；|\/|,|，|\|/;
  const sortSingle = (singer) =>
    singersRx.test(singer || '')
      ? String(singer)
          .split(singersRx)
          .map((s) => s.trim())
          .filter((s) => s)
          .sort((a, b) => a.localeCompare(b))
          .join('、')
      : (singer || '');

  // getIntv：原项目吃 "m:ss"/"h:mm:ss" 字符串；本壳 normalizeSong 已给秒数，两者都兼容
  const getIntv = (interval) => {
    if (typeof interval === 'number') return Math.round(interval || 0);
    if (!interval) return 0;
    let parts = String(interval).split(':');
    let v = 0, unit = 1;
    while (parts.length) {
      const n = parseInt(parts.pop(), 10);
      if (Number.isNaN(n)) break;
      v += n * unit;
      unit *= 60;
    }
    return v;
  };

  /* ── 开关（默认开启，localStorage 持久化；对应原 download.isUseOtherSource 语义） ── */
  let memSwitch = null; // 无 localStorage 环境（Node 测试）的内存回退
  const settings = {
    get autoSwitchSource() {
      try {
        const v = localStorage.getItem(STORAGE_KEY);
        return v === null ? true : v !== '0';
      } catch {
        return memSwitch === null ? true : memSwitch;
      }
    },
    set autoSwitchSource(v) {
      try { localStorage.setItem(STORAGE_KEY, v ? '1' : '0'); }
      catch { memSwitch = !!v; }
    },
  };

  /* ── 运行时注入（views.js init 时调用）──────────────────────────────────
   * searcher:    (platform, keyword, page) => Promise<{results, errors}>   ← shell 的 searchPlatform
   * platforms:   ['wy','tx','kg','kw','mg']
   * normalize:   raw search item => {source,id,name,artist,album,duration} ← A.normalizeSong
   */
  let searcher = null;
  let platforms = ['wy', 'tx', 'kg', 'kw', 'mg'];
  let normalize = null;

  function init({ searcher: s, platforms: p, normalize: n } = {}) {
    if (typeof s === 'function') searcher = s;
    if (Array.isArray(p) && p.length) platforms = p;
    if (typeof n === 'function') normalize = n;
  }

  /* ── 匹配核心：原样移植 findMusic 的筛选/分级（输入已归一化候选列表） ── */
  function matchCandidates(query, lists) {
    const fMusicName = filterStr(query.name);
    const fSinger = filterStr(sortSingle(query.artist || ''));
    const fAlbumName = filterStr(query.album || '');
    const fInterval = getIntv(query.duration);
    if (!fMusicName) return [];

    const isEqualsInterval = (intv) => Math.abs((fInterval || intv) - (intv || fInterval)) <= 5;
    const isEqualsVersionChar = (name) => {
      for (const c of VERSION_CHARS) if (name.includes(c) !== fMusicName.includes(c)) return false;
      return true;
    };
    const isIncludesName = (name) =>
      (fMusicName.includes(name) || name.includes(fMusicName)) && isEqualsVersionChar(name);
    const isIncludesSinger = (singer) =>
      fSinger ? (fSinger.includes(singer) || singer.includes(fSinger)) : true;
    const isEqualsAlbum = (album) => (fAlbumName ? fAlbumName === album : true);

    // 归一化 + 预计算 f* 字段（对应原 item.fSinger/fMusicName/fAlbumName/fInterval）
    const items = [];
    for (const { list } of lists) {
      for (const raw of list || []) {
        const n = normalize ? normalize(raw) : raw;
        if (!n || !n.name) continue;
        items.push({
          ...n,
          fMusicName: filterStr(n.name),
          fSinger: filterStr(sortSingle(n.artist || '')),
          fAlbumName: filterStr(n.album || ''),
          fInterval: getIntv(n.duration),
        });
      }
    }

    // 每平台三级筛选（原版：歌名精确+歌手包含 → 歌手精确+歌名包含 → 专辑+歌手+歌名；均先验时长 ±5s）
    const perSource = lists
      .map(({ source }) => {
        const pool = items.filter((it) => it.source === source);
        if (!pool.length) return null;
        let hit = pool.find((it) =>
          isEqualsInterval(it.fInterval) && it.fMusicName === fMusicName && isIncludesSinger(it.fSinger));
        if (!hit) hit = pool.find((it) =>
          isEqualsInterval(it.fInterval) && it.fSinger === fSinger && isIncludesName(it.fMusicName));
        if (!hit) hit = pool.find((it) =>
          isEqualsInterval(it.fInterval) && isEqualsAlbum(it.fAlbumName) &&
          isIncludesSinger(it.fSinger) && isIncludesName(it.fMusicName));
        return hit;
      })
      .filter(Boolean);

    // 全局 9 级严格度排序（原版 sortMusic：按级从高到低 splice 取出，级内保持平台列表原顺序）
    const out = [];
    const take = (cb) => {
      const picked = [];
      for (let i = perSource.length - 1; i > -1; i--) {
        if (cb(perSource[i])) { picked.push(perSource[i]); perSource.splice(i, 1); }
      }
      out.push(...picked.reverse());
    };
    take((it) => it.fSinger === fSinger && it.fMusicName === fMusicName && (it.duration || '') == (query.duration || ''));
    take((it) => it.fMusicName === fMusicName && it.fSinger === fSinger && it.fAlbumName === fAlbumName);
    take((it) => it.fSinger === fSinger && it.fMusicName === fMusicName);
    take((it) => it.fMusicName === fMusicName && (it.duration || '') == (query.duration || ''));
    take((it) => it.fSinger === fSinger && (it.duration || '') == (query.duration || ''));
    take((it) => (it.duration || '') == (query.duration || ''));
    take((it) => it.fMusicName === fMusicName);
    take((it) => it.fSinger === fSinger);
    take((it) => it.fAlbumName === fAlbumName);
    out.push(...perSource);

    return out.slice(0, CANDIDATE_CAP);
  }

  /* ── getOtherSource：跨平台搜索 + 匹配（15s 超时 + 缓存，原版语义） ── */
  const matchCache = new Map();
  const inFlight = new Map();

  async function findOtherSource(song) {
    if (!song || !song.name) return [];
    const key = `${song.source}_${song.id}`;
    if (matchCache.has(key)) return matchCache.get(key);
    if (inFlight.has(key)) return inFlight.get(key);

    const promise = (async () => {
      const work = (async () => {
        if (!searcher) throw new Error('searcher 未注入');
        const kw = `${song.name} ${song.artist || ''}`.trim();
        const others = platforms.filter((p) => p !== song.source);
        // 原版：各平台 .catch(_ => null) —— 单平台搜索失败只丢该平台，不影响其它
        const lists = await Promise.all(others.map(async (p) => {
          try {
            const r = await searcher(p, kw, 1);
            return { source: p, list: (r && r.results ? r.results : []).slice(0, 25) };
          } catch {
            return { source: p, list: [] };
          }
        }));
        return matchCandidates(song, lists);
      })();
      return Promise.race([
        work,
        new Promise((_, rej) => setTimeout(() => rej(new Error('find music timeout')), 15000)),
      ]);
    })();

    inFlight.set(key, promise);
    try {
      const res = await promise;
      if (matchCache.size > 10) matchCache.clear();
      matchCache.set(key, res);
      return res;
    } finally {
      inFlight.delete(key);
    }
  }

  /* ── 换源解析器：当前源全弹药失败 → 按匹配严格度逐个尝试其它平台 ─────────
   * 对应原版 getMusicUrl(allowToggleSource) + getOnlineOtherSourceMusicUrl：
   * 逐个候选（跳过已试源），任一解析成功立即返回；全败才抛错。
   */
  async function resolveWithAutoSwitch(song, quality, { onCandidate, musicInfoFor, registry: reg } = {}) {
    const registry = reg || (typeof window !== 'undefined' ? window.LX_AMMO && window.LX_AMMO.registry : null);
    if (!registry) throw new Error('Ammo 未初始化，无法解析音频');
    const mi = (s) =>
      musicInfoFor
        ? musicInfoFor(s)
        : {
            id: s.id, source: s.source, name: s.name, artist: s.artist, album: s.album,
            songmid: s.id, strMediaMid: s.strMediaMid || s.id, musicid: s.id, hash: s.id,
            copyrightId: s.id, type: quality,
          };

    let primaryError = null;
    try {
      return await registry.resolveWithFallback(song.source, song.id, quality, mi(song));
    } catch (e) {
      primaryError = e;
    }

    if (!settings.autoSwitchSource) throw primaryError;

    let candidates = [];
    try { candidates = await findOtherSource(song); } catch {}

    const tried = new Set([song.source]);
    const failed = [];
    for (const cand of candidates) {
      if (tried.has(cand.source)) continue;
      tried.add(cand.source);
      if (onCandidate) { try { onCandidate(cand); } catch {} }
      try {
        const r = await registry.resolveWithFallback(cand.source, cand.id, quality, mi(cand));
        return { ...r, switchedFrom: song.source, switchedTo: cand.source, song: cand };
      } catch (e) {
        failed.push(`${cand.source}: ${e.message || e}`);
      }
    }

    const err = new Error(
      candidates.length
        ? `所有解析途径均失败（含 ${candidates.length} 个自动换源候选）`
        : '所有解析途径均失败，未找到可换源',
    );
    err.details = [`${song.source}: ${primaryError.message || primaryError}`, ...failed];
    throw err;
  }

  const API = {
    init, settings,
    findOtherSource, matchCandidates, resolveWithAutoSwitch,
    filterStr, sortSingle, getIntv, VERSION_CHARS,
  };
  if (typeof window !== 'undefined') window.LX_OTHER_SOURCE = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
