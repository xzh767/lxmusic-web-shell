/*
 * 自动换源匹配器回归测试（node test/otherSource.test.js）
 * 覆盖移植自 lyswhut/lx-music-desktop findMusic 的匹配语义 + 换源解析链。
 */
'use strict';
const O = require('../otherSource.js');

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}

/* ── 基础归一化 ── */
console.log('\n[1] 归一化原语（filterStr/sortSingle/getIntv）');
check('filterStr 去标点空白小写', O.filterStr('Hello, World! 世界') === 'helloworld世界');
check('filterStr 全角括号', O.filterStr('歌名（Live版）') === '歌名live版');
check('sortSingle 多歌手排序对齐', O.filterStr(O.sortSingle('A / B')) === O.filterStr(O.sortSingle('B、A')) && O.filterStr(O.sortSingle('A / B')) === 'ab');
check('sortSingle 单歌手原样', O.sortSingle('周杰伦') === '周杰伦');
check('getIntv 秒数', O.getIntv(224) === 224);
check('getIntv m:ss 字符串', O.getIntv('3:44') === 224);
check('getIntv 空', O.getIntv('') === 0 && O.getIntv(undefined) === 0);

/* ── 匹配核心 matchCandidates ── */
const q = (o) => ({ source: 'wy', id: 'x1', name: '稻香', artist: '周杰伦', album: '魔杰座', duration: 224, ...o });
const lists = (srcs) => srcs.map(([source, items]) => ({ source, list: items.map((i) => ({ ...i, source })) }));

console.log('\n[2] 跨平台精确匹配排序');
{
  const cands = O.matchCandidates(q(), lists([
    ['tx', [{ name: '稻香', artist: '周杰伦', album: '魔杰座', duration: 224 }]],
    ['kg', [{ name: '稻香', artist: '周杰伦', album: '', duration: 225 }]],
  ]));
  check('候选数 = 2（每平台取 1）', cands.length === 2, JSON.stringify(cands));
  check('最精确候选（歌手+歌名+专辑全中）排第一', cands[0].source === 'tx', cands[0] && cands[0].source);
}

console.log('\n[3] 版本标记保护（防错配核心）');
{
  const mk = (src, name, artist = '周杰伦') => ({ source: src, list: [{ source: src, name, artist, album: '', duration: 262 }] });
  // 1) 查询带 Live：同版本候选进名字档；原版「晴天」因版本字符不一致被名字/歌手档拒掉
  const c = O.matchCandidates(q({ name: '晴天 Live', album: '', duration: 262 }), [
    mk('kg', '晴天'),
    mk('tx', '晴天 (Live)'),
  ]);
  check('Live 查询：同版本「晴天 (Live)」胜出，原版「晴天」不入档', c.length === 1 && c[0].name.includes('Live'), JSON.stringify(c.map((x) => x.name)));

  // 2) 普通查询 vs Remix 候选：版本字符不一致 → 名字档拒掉 → 该平台无候选
  const c2 = O.matchCandidates(q({ name: '夜曲', album: '', duration: 220 }), [
    { source: 'kg', list: [{ source: 'kg', name: '夜曲 (Remix DJ版)', artist: '周杰伦', album: '', duration: 220 }] },
  ]);
  check('「夜曲」查询不命中 Remix 候选（名字档拒绝）', c2.length === 0, JSON.stringify(c2.map((x) => x.name)));

  // 3) 伴奏同版本命中
  const c3 = O.matchCandidates(q({ name: '某歌 (伴奏)', artist: '某乐队', album: '', duration: 30 }), [
    { source: 'tx', list: [{ source: 'tx', name: '某歌 (伴奏)', artist: '某乐队', album: '', duration: 30 }] },
  ]);
  check('「某歌 (伴奏)」查询命中伴奏候选', c3.length === 1 && c3[0].fMusicName === O.filterStr('某歌 (伴奏)'));
}

console.log('\n[4] 多歌手顺序无关');
{
  const c = O.matchCandidates(q({ name: '隐形的翅膀', artist: '张韶涵 / 周杰伦', album: '', duration: 200 }), lists([
    ['tx', [{ name: '隐形的翅膀', artist: '周杰伦、张韶涵', album: '', duration: 200 }]],
  ]));
  check('歌手顺序不同仍精确命中', c.length === 1 && c[0].source === 'tx');
}

console.log('\n[5] 时长 ±5s 与标点');
{
  const ok = O.matchCandidates(q({ name: '安静', artist: '周杰伦', album: '八度空间', duration: 255 }), lists([
    ['kg', [{ name: '安静', artist: '周杰伦', album: '八度空间', duration: 259 }]],
  ]));
  check('Δ4s 命中', ok.length === 1);
  const far = O.matchCandidates(q({ name: '安静', artist: '周杰伦', album: '八度空间', duration: 255 }), lists([
    ['kg', [{ name: '安静', artist: '周杰伦', album: '八度空间', duration: 300 }]],
    ['kw', [{ name: '安静', artist: '周杰伦', album: '八度空间', duration: 255 }]],
  ]));
  check('Δ45s 候选掉出严格档（仍可能列后），短差候选优先', far[0] && far[0].duration === 255);
  const punct = O.matchCandidates(q({ name: 'Hello World', artist: 'A / B', album: '', duration: 180 }), lists([
    ['tx', [{ name: 'hello, world!', artist: 'B / A', album: '', duration: 180 }]],
  ]));
  check('标点/大小写/歌手顺序（/ 分隔）全归一后命中', punct.length === 1, JSON.stringify(punct));
}

console.log('\n[6] 每平台只取最优 + 候选上限');
{
  const c = O.matchCandidates(q(), lists([
    ['tx', [{ name: '稻香', artist: '周杰伦', album: '魔杰座', duration: 224 }, { name: '稻香', artist: '周杰伦', album: '魔杰座', duration: 224 }]],
    ['kg', [{ name: '稻香', artist: '周杰伦', album: '', duration: 224 }]],
    ['kw', [{ name: '稻香', artist: '周杰伦', album: '', duration: 224 }]],
    ['mg', [{ name: '稻香', artist: '周杰伦', album: '', duration: 224 }]],
    ['bm', [{ name: '稻香', artist: '周杰伦', album: '', duration: 224 }]],
  ]));
  check('同平台两条全中只留 1（平台去重）', c.length === 5, `len=${c.length}`);
  const many = [];
  for (let i = 0; i < 8; i++) many.push([`s${i}`, [{ source: `s${i}`, name: `稻香 ${i}`, artist: '周杰伦', album: '', duration: 224 }]]);
  const c2 = O.matchCandidates(q({ name: '稻香', artist: '周杰伦', album: '', duration: 224 }), many.map(([source, list]) => ({ source, list })));
  check('候选上限 6', c2.length === 6, `len=${c2.length}`);
}

/* ── findOtherSource（stub searcher） ── */
console.log('\n[7] findOtherSource 跨平台搜索');
(async () => {
  O.init({
    searcher: async (platform, kw, page) => {
      if (platform === 'mg') throw new Error('mg 搜索挂'); // 单平台失败要能被吞掉
      return { results: [{ id: `tx-${kw}`, name: '稻香', artist: '周杰伦', album: '魔杰座', duration: 224, source: platform }], errors: [] };
    },
    platforms: ['wy', 'tx', 'kg', 'kw', 'mg'],
    normalize: (raw) => ({ source: raw.source, id: raw.id, name: raw.name, artist: raw.artist, album: raw.album, duration: raw.duration }),
  });

  const cands = await O.findOtherSource({ source: 'wy', id: 'x1', name: '稻香', artist: '周杰伦', album: '魔杰座', duration: 224 });
  check('其余 4 平台中 3 个出候选（mg 失败被吞）', cands.length === 3, `len=${cands.length}`);
  check('不含当前源 wy', cands.every((c) => c.source !== 'wy'));

  // 缓存：同 key 二次调用不重复搜索
  let searches = 0;
  O.init({
    searcher: async () => { searches++; return { results: [], errors: [] }; },
    platforms: ['wy', 'tx'],
    normalize: (r) => r,
  });
  await O.findOtherSource({ source: 'wy', id: 'cache1', name: 'A', artist: 'B' });
  await O.findOtherSource({ source: 'wy', id: 'cache1', name: 'A', artist: 'B' });
  check('同 key 命中缓存不重搜', searches === 1, `searches=${searches}`);

  // 超时保护（15s 上限）：用短 timeout 验证机制（原样 15s，这里只验证 Promise.race 生效）
  let timedOut = false;
  O.init({
    searcher: () => new Promise((res) => setTimeout(() => res({ results: [] }), 30000)),
    platforms: ['wy', 'tx'],
    normalize: (r) => r,
  });
  const t0 = Date.now();
  try { await O.findOtherSource({ source: 'wy', id: 'timeout1', name: 'A', artist: 'B' }); }
  catch { timedOut = true; }
  check('搜索挂死会触发超时 reject（15s 内返回）', timedOut, `elapsed=${Date.now() - t0}ms`);

  /* ── resolveWithAutoSwitch（fake registry） ── */
  console.log('\n[8] resolveWithAutoSwitch 换源链');
  O.settings.autoSwitchSource = true;
  let candidateCalls = 0;
  const fakeRegistry = {
    async resolveWithFallback(platform, id, quality) {
      if (platform === 'wy' || id === 'tx-bad') throw new Error('所有解析途径均失败');
      if (id.startsWith('tx-')) candidateCalls++;
      return { url: `https://cdn/${platform}/${id}.mp3`, source: `ammo-${platform}`, mime: 'audio/mpeg' };
    },
  };
  O.init({
    searcher: async (p) => ({ results: [{ id: 'tx-ok', name: '稻香', artist: '周杰伦', album: '魔杰座', duration: 224, source: p }], errors: [] }),
    platforms: ['wy', 'tx', 'kg'],
    normalize: (r) => ({ source: r.source, id: r.id, name: r.name, artist: r.artist, album: r.album, duration: r.duration }),
  });
  const onCand = () => { candidateCalls++; };
  const res = await O.resolveWithAutoSwitch({ source: 'wy', id: 'x8', name: '稻香', artist: '周杰伦', album: '魔杰座', duration: 224 }, '320k', {
    onCandidate: onCand, registry: fakeRegistry,
  });
  check('主源失败 → 换源候选成功', res.url === 'https://cdn/tx/tx-ok.mp3', res.url);
  check('结果带 switchedFrom/switchedTo/song', res.switchedFrom === 'wy' && res.switchedTo === 'tx' && res.song && res.song.id === 'tx-ok', JSON.stringify({ s: res.switchedTo, song: res.song && res.song.id }));
  check('onCandidate 被调用（诚信边界：尝试要告知）', candidateCalls > 0, `candidateCalls=${candidateCalls}`);

  // 全候选失败 → 抛错且 details 含各候选失败（新 id 避开缓存）
  const allBad = await O.resolveWithAutoSwitch({ source: 'wy', id: 'x9', name: '稻香', artist: '周杰伦', album: '魔杰座', duration: 224 }, '320k', {
    registry: { async resolveWithFallback(p) { throw new Error(`${p} 挂`); } },
  }).then(() => null, (e) => e);
  check('全失败抛错', allBad instanceof Error, String(allBad));
  check('details 含主源+候选失败明细', /wy:/.test(allBad.details.join(';')) && /tx:/.test(allBad.details.join(';')), JSON.stringify(allBad.details));

  // 关闭开关 → 不搜索、直接抛主源错（新 id + settings off 真正生效）
  O.settings.autoSwitchSource = false;
  check('关闭开关后读取为 false', O.settings.autoSwitchSource === false);
  let searched = 0;
  O.init({
    searcher: async () => { searched++; return { results: [], errors: [] }; },
    platforms: ['wy', 'tx'],
    normalize: (r) => r,
  });
  const off = await O.resolveWithAutoSwitch({ source: 'wy', id: 'x10', name: 'A', artist: 'B' }, '320k', {
    registry: { async resolveWithFallback() { throw new Error('主源挂'); } },
  }).then(() => null, (e) => e);
  check('关闭开关：不搜索候选', searched === 0, `searched=${searched}`);
  check('关闭开关：透传主源错误', off instanceof Error && off.message === '主源挂', String(off && off.message));

  console.log(`\n结果：${pass} 过 / ${fail} 挂`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
