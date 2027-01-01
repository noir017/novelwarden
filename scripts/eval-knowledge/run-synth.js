#!/usr/bin/env node
'use strict';
/**
 * P0 合成实验。零模型调用，只写临时目录。
 *   node scripts/eval-knowledge/run-synth.js h
 *   node scripts/eval-knowledge/run-synth.js r 250 late same,alias   （章数、交接在早期还是近期、只跑哪几种）
 *   node scripts/eval-knowledge/run-synth.js i
 * 输出一行 JSON。A 现状；A+ 不改代码、拿设定条目的「变化」当主题文档；B 只改查询；C 统一文档。
 */
const fs = require('fs');
const path = require('path');
const { src, tempDir, writeBook, openBook, put, has, clip, pad } = require('./lib');
const B = require('./groupB');
const C = require('./groupC');
const S = require('./scenarios');

const BUDGET = 6000;
const chapterRel = (c) => `chapters/${c.volume ? `${c.volume}/` : ''}${pad(c.no)}-${c.title ?? `第${c.no}回`}.txt`;
const stageText = (c, text, quote) => `${text}〔依据：${chapterRel(c)}「${quote}」〕`;

/** A 组固定动作：写前简报，再按问题里的词逐个搜前文。 */
async function askA(book, no, q, terms = q.terms) {
  const brief = await book.call('brief', { chapter: no });
  const found = [];
  for (const t of terms) found.push(await book.call('search', { pattern: t, to: no - 1 }));
  return { brief, search: found.join('\n'), trips: 1 + terms.length };
}
/** A 组翻到底：同一个词从头逐条翻页，直到看见要找的那句，记下一共读了多少字。 */
async function pageUntil(book, no, terms, needles) {
  let chars = 0;
  let trips = 0;
  for (const t of terms) {
    for (let offset = 0; ; offset += 40) {
      const text = await book.call('search', { pattern: t, to: no - 1, offset });
      chars += text.length;
      trips += 1;
      if (needles.some((n) => has(text, n))) return { chars, trips, found: true };
      if (!text.includes('接着看传 offset')) break;
    }
  }
  return { chars, trips, found: false };
}

// ---------------------------------------------------------------- H

const formsOf = (no) => { const e = S.EVENTS_H[no]; return [...e.f, ...e.s.map((x) => x.replace(/^[^：]+：/, '')), ...e.k.map((k) => k[2])].filter((x) => x.length >= 6); };
const CHECK = [
  { at: 19, need: [[3, 10, 16]] },
  { at: 32, need: [[3, 10, 16], [19, 33]] },
  { at: 33, need: [[32], [19]] },
  { at: 34, need: [[32], [19, 33], [33]] },
  { at: 41, need: [[32], [19, 33], [40]] },
];
function grade(text, c) {
  const see = (no) => formsOf(no).some((f) => has(text, f));
  const need = c.need.map((g) => g.some(see));
  const leak = Object.keys(S.EVENTS_H).map(Number).filter((no) => no > c.at && see(no));
  return { need, ok: need.every(Boolean), leak, chars: text.length };
}
const LATE = '蓝封副钥';

async function runH() {
  const chapters = S.chaptersH();
  const changesKey = [3, 32, 40].map((no) => { const k = S.EVENTS_H[no].k[0]; return `- 第 ${no} 章 · ${k[1]}${k[1] === '保管' ? '〔替换〕' : ''}：${k[2]}`; }).join('\n');
  const loreA = [{ name: '北库铜钥', keywords: ['北库', '铜钥'], body: '开北库的铜钥。' }];
  const lorePlus = [{ ...loreA[0], body: '开北库的铜钥。\n\n## 保管\n\n管事保管。', changes: changesKey }];
  const cardsPlus = S.CARDS.map((c) => (c.name === '小林' ? { ...c, changes: '- 第 19 章 · 身份：可以独自开北库\n- 第 33 章 · 身份：仍可独自开北库；本人担心会被撤销，还没有撤销的事' } : c));
  const mk = async (tag, cards, lore) => { const d = tempDir(tag); await writeBook(d, { chapters, cards, lore }); return openBook(d); };
  const a = await mk('h-a', S.CARDS, loreA);
  const p = await mk('h-p', cardsPlus, lorePlus);
  const store = new C.Store(a.dir);
  let cWrites = 0;
  for (const c of chapters) for (const [rel, section, text] of S.EVENTS_H[c.no]?.k ?? []) {
    store.put(`${rel}.md`, { section, no: c.no, text: stageText(c, text, S.EVENTS_H[c.no].f[1]), aliases: rel.includes('北库') ? ['北库', '铜钥'] : [] });
    cWrites++;
  }
  const ib = await B.buildIndex(a.project);
  const ic = C.buildIndexC(store, ib.bodies);
  const rows = [];
  for (const c of CHECK) {
    const ra = await askA(a, c.at, S.ASK_H);
    const rp = await p.call('brief', { chapter: c.at });
    rows.push({
      at: c.at,
      'A 简报': grade(ra.brief, c), 'A 简报+搜索': grade(`${ra.brief}\n${ra.search}`, c), 'A+ 简报': grade(rp, c),
      B: grade(B.topic(ib, S.ASK_H.ask, c.at, { maxChars: BUDGET }).text, c), C: grade(C.topicC(ic, S.ASK_H.ask, c.at, { maxChars: BUDGET }).text, c),
    });
  }
  // 泄露：第 40 章以后才补的别名、简介、关联、标题、底稿、待核。
  const ld = tempDir('h-leak');
  await writeBook(ld, { chapters, cards: S.CARDS, lore: [{ ...loreA[0], keywords: ['北库', '铜钥', LATE], body: `开北库的铜钥，另有${LATE}。`, changes: changesKey }, { name: LATE, keywords: [], body: '副钥去向待核。', changes: '- 第 40 章 · 概要：账册里发现' }] });
  const leak = openBook(ld);
  const ls = new C.Store(ld);
  for (const c of chapters) for (const [rel, section, text] of S.EVENTS_H[c.no]?.k ?? []) ls.put(`${rel}.md`, { section, no: c.no, text: stageText(c, text, S.EVENTS_H[c.no].f[1]) });
  ls.put('物品/北库铜钥.md', { aliases: [LATE], related: [`物品/${LATE}`], summary: `铜钥与${LATE}的去向。` });
  ls.put(`物品/${LATE}.md`, { section: '来历', no: 40, text: '账册里发现。', summary: '早年另配的一把。' });
  const ll = await B.buildIndex(leak.project);
  const lc = C.buildIndexC(ls, ll.bodies);
  const at = 33;
  const probe = {
    'A brief': await leak.call('brief', { chapter: at }),
    'A search to=32（缺省种类）': await leak.call('search', { pattern: '北库', to: at - 1 }),
    'A search to=32 点名 lore': await leak.call('search', { pattern: '北库', to: at - 1, kinds: ['lore', 'chapter', 'plot'] }),
    'A search 不带 to': await leak.call('search', { pattern: '北库' }),
    'A catalog lore': await leak.call('catalog', { scope: 'lore' }),
    'A read lore 全档': await leak.call('read', { target: 'lore:北库铜钥' }),
    'A impact chapter:19': await leak.call('impact', { target: 'chapter:19' }),
    'B 主题查询': B.topic(ll, S.ASK_H.ask, at).text,
    'C 目录（设计稿初版）': C.directory(ls, at, { gated: false }),
    'C 目录（只给名字、按起点过滤）': C.directory(ls, at, { gated: true }),
    'C 主题查询': C.topicC(lc, S.ASK_H.ask, at).text,
  };
  // 每次变化要写几处：A 数细纲里的行，C 数文档里的阶段（两组的细纲梗概都不算）。
  const writes = Object.entries(S.EVENTS_H).map(([no, e]) => ({ no: Number(no), A处: e.s.length + 1, A文件: 1, C处: e.k.length, C文件: new Set(e.k.map((k) => k[0])).size }));
  // 补录：把第 19 章的阶段最后才写，结果应当一样。
  const late = new C.Store(tempDir('h-late'));
  for (const c of [...chapters].sort((x, y) => (x.no === 19 ? 1 : 0) - (y.no === 19 ? 1 : 0))) for (const [rel, section, text] of S.EVENTS_H[c.no]?.k ?? []) late.put(`${rel}.md`, { section, no: c.no, text: stageText(c, text, S.EVENTS_H[c.no].f[1]), aliases: rel.includes('北库') ? ['北库', '铜钥'] : [] });
  const same = late.list().every((rel) => late.raw(rel) === store.raw(rel));
  return { rows, leakAt33: Object.fromEntries(Object.entries(probe).map(([k, v]) => [k, has(v, LATE)])), writes, cWrites, backfillSame: same };
}

// ---------------------------------------------------------------- R

async function runR(size, where, only) {
  const out = [];
  for (const variant of only ?? ['same', 'alias', 'pronoun', 'nolink', 'norecord']) {
    const bk = S.bookR(size, variant, where);
    const K = bk.K;
    const d = tempDir(`r-${size}`);
    await writeBook(d, bk);
    const a = openBook(d);
    const lp = K.filter((no) => !(variant === 'norecord' && no === K[2])).map((no) => `- 第 ${no} 章 · 归属：${bk.rec[no]}`).join('\n');
    const pd = tempDir(`rp-${size}`);
    await writeBook(pd, { ...bk, lore: [{ ...bk.lore[0], changes: lp }] });
    const p = openBook(pd);
    const store = new C.Store(d);
    for (const no of K) {
      if (variant === 'norecord' && no === K[2]) continue;
      const q = [bk.gold.base, bk.gold.before, bk.gold.handover, bk.gold.conflict][K.indexOf(no)];
      store.put('物品/账房算盘.md', { section: no === K[0] ? '辨认' : '归属', no, text: stageText({ no }, bk.rec[no], q), aliases: variant === 'nolink' ? [] : ['算盘', '甲盘', '乙盘', '算具'] });
    }
    for (const c of bk.chapters) for (const f of c.facts) if (!Object.values(bk.gold).includes(f.evidence)) {
      const t = f.evidence.includes('布庄') ? ['物品/布庄算盘', '损坏'] : f.evidence.includes('木匠') ? ['物品/算盘架', '修理'] : ['人物/小周', '打算'];
      store.put(`${t[0]}.md`, { section: t[1], no: c.no, text: stageText(c, f.statement, f.evidence) });
    }
    const ib = await B.buildIndex(a.project);
    const terms = [...new Set([...S.ASK_R.terms, ...B.expand(ib, S.ASK_R.ask).topics.flatMap((t) => t.aliases)])];
    const t0 = Date.now();
    const ra = await askA(a, size, S.ASK_R, terms);
    const aMs = Date.now() - t0;
    const t1 = process.hrtime.bigint();
    const rb = B.topic(ib, S.ASK_R.ask, size, { maxChars: BUDGET });
    const bHot = Number(process.hrtime.bigint() - t1) / 1e6;
    const ic = C.buildIndexC(store, ib.bodies);
    const rc = C.topicC(ic, S.ASK_R.ask, size, { maxChars: BUDGET });
    const pb = await p.call('brief', { chapter: size });
    const forms = { 辨认: [bk.gold.base, bk.rec[K[0]]], 交接前: [bk.gold.before, bk.rec[K[1]]], 交接: [bk.gold.handover, bk.rec[K[2]]], 冲突: [bk.gold.conflict, bk.rec[K[3]]] };
    const see = (t) => Object.fromEntries(Object.entries(forms).map(([no, f]) => [no, f.some((x) => has(t, x))]));
    const top10 = (items) => Object.values(forms).filter((f) => items.slice(-10).some((i) => f.some((x) => has(`${i.text}${i.evidence ?? ''}`, x)))).length;
    out.push({
      size, where, variant,
      'A 简报': see(ra.brief), 'A 简报+搜索': see(`${ra.brief}\n${ra.search}`), 'A 搜索字数': ra.search.length, 'A 往返': ra.trips,
      'A 翻到交接句': await pageUntil(a, size, terms, forms.交接),
      'A+ 简报': see(pb), B: see(rb.text), 'B 字数': rb.text.length, C: see(rc.text), 'C 字数': rc.text.length,
      '末10条命中': { B: top10(rb.items), C: top10(rc.items) },
      ms: { A: aMs, B建索引: Math.round(ib.buildMs), B热查: Math.round(bHot), C建索引: Math.round(ic.buildMs) },
    });
  }
  return out;
}

// ---------------------------------------------------------------- I

function chaptersI() {
  const base = S.chaptersH({ last: 26, volumes: true });
  const set = (no, body, state, fact) => Object.assign(base[no - 1], { body: `第 ${no} 天，院子里照常点名。\n\n${body}\n\n天黑以后各自散了。`, state: [state], facts: fact ? [fact] : [] });
  set(24, '小林凭资格独自开了北库的门，搬出两箱旧账。', '小林：凭资格独自开北库，搬出旧账', { statement: '小林凭资格独自开过北库', evidence: '小林凭资格独自开了北库的门，搬出两箱旧账。' });
  set(25, '守门的老人见了小林，没有再盘问。', '小林：守门人不再盘问她');
  base.push({ no: 27, volume: '第一卷', body: '', plan: '管事让小林凭资格独自入库值夜。', state: [] });
  base.push({ no: 28, volume: '第一卷', body: '', plan: '小林从北库门口路过，去街上买灯油。', state: [] });
  return base;
}
async function mkI() {
  const d = tempDir('i');
  const chapters = chaptersI();
  await writeBook(d, { chapters, cards: S.CARDS, lore: [{ name: '北库铜钥', keywords: ['北库', '铜钥'], body: '开北库的铜钥。' }] });
  const store = new C.Store(d);
  for (const c of chapters.filter((x) => x.body)) for (const [rel, section, text] of (c.no === 24 || c.no === 25 ? [] : (S.EVENTS_H[c.no]?.k ?? []))) store.put(`${rel}.md`, { section, no: c.no, text: stageText(c, text, S.EVENTS_H[c.no].f[1]) });
  store.put('人物/小林.md', { section: '经历', no: 24, text: stageText(chapters[23], '凭资格独自开过北库，搬出旧账。', '小林凭资格独自开了北库的门，搬出两箱旧账。') });
  const ch19 = chapters[18];
  const base = fs.readFileSync(path.join(d, chapterRel(ch19)), 'utf8').trim();
  put(d, `.novelwarden/checkpoints/syncbase/${src.fsm.hash(base)}.txt`, base);
  return { book: openBook(d), store, rel: chapterRel(ch19), base, d };
}
async function detect(x, now) {
  put(x.d, x.rel, now);
  x.book.project.invalidate();
  const ch = (await x.book.project.listChapters()).find((c) => c.relPath === x.rel);
  const plot = (await x.book.project.listPlots()).find((p) => p.relPath === x.book.project.plotPathForChapter(x.rel));
  const freshness = src.fresh.freshnessOf(plot.sourceHash, ch);
  const rep = await src.review.buildContinuityReview(x.book.project);
  const impact = await x.book.call('impact', { target: 'chapter:19' });
  const ib = await B.buildIndex(x.book.project);
  // 改动过大、章节退回待同步时，这一章的记录照样要能反查：用改动前的记录去对现在的正文。
  const facts = src.cont.parseContinuityFacts(plot.sections.连续性事实).map((f) => ({ no: 19, chapter: x.rel, kind: '事实', text: f.statement, evidence: f.evidence }));
  const index = { ...ib, records: [...ib.records.filter((r) => r.chapter !== x.rel), ...facts] };
  const af = B.affected(index, 19, x.rel, x.base, now);
  const planned = af.candidates.filter((r) => r.kind === '计划').map((r) => r.no);
  const ac = C.affectedC(C.buildIndexC(x.store, ib.bodies), x.rel, now);
  const listed = (no) => new RegExp(`(chapter|plot):${no}[《（]`).test(impact);
  return {
    章节状态: freshness,
    'A 失效引文': rep.brokenEvidence.filter((b) => b.chapterPath === x.rel).length,
    'A impact 列出': [24, 25, 27, 28].filter(listed),
    'B 直接引用': af.direct.map((r) => r.stands), 'B 有前后句对照': af.diff.length > 0 && af.diff.every((h) => h.before && h.after), 'B 候选后文': [...new Set(af.candidates.map((r) => r.no))].sort((m, n) => m - n),
    'C 直接引用': ac.map((r) => r.stands), 'C 候选后文（含同一套计划检索）': [...new Set([...x.store.list().map((r) => x.store.read(r)).filter((dd) => ac.some((y) => y.doc === dd.rel)).flatMap((dd) => dd.stages.filter((s) => s.no > 19).map((s) => s.no)), ...planned])].sort((m, n) => m - n),
  };
}
async function runI() {
  const out = {};
  const t = async (from, to) => { const x = await mkI(); return detect(x, x.base.replace(from, to)); };
  out['无关标点'] = await t('照常点名。', '照常点名！');
  out['否定词'] = await t('准许独自入库', '未准许独自入库');
  out['后接“只是演练”'] = await t('里添上小林。', '里添上小林。管事笑了笑，说刚才只是演练，作不得数。');
  {
    const x = await mkI();
    put(x.d, 'chapters/第二卷/019-另一回.txt', '另一卷的第十九章，写的是别处的事。');
    x.book.project.invalidate();
    const sync = await x.book.call('sync', { chapter: 19, markSynced: true });
    const ib = await B.buildIndex(x.book.project);
    const byNo = ib.records.filter((r) => r.no === 19 && r.evidence).length;
    const byPath = ib.records.filter((r) => r.chapter === 'chapters/第二卷/019-另一回.txt').length;
    out['同号不同卷'] = { 'A 按章号同步': sync.slice(0, 40), 'B 另一卷误挂记录': byPath, '第 19 章记录数': byNo, 'C 误挂': x.store.list().flatMap((r) => x.store.read(r).stages).filter((s) => s.source === 'chapters/第二卷/019-另一回.txt').length };
  }
  {
    const x = await mkI();
    const r = await x.book.call('rename', { target: 'chapter:19', name: '当众宣布' });
    x.book.project.invalidate();
    const ib = await B.buildIndex(x.book.project);
    const now = ib.records.find((y) => y.no === 19 && y.evidence);
    const dangling = x.store.list().flatMap((f) => x.store.read(f).stages).filter((s) => s.source && !fs.existsSync(path.join(x.d, s.source))).length;
    out['改名'] = { 回执: r.slice(0, 60), 'B 引用仍成立': !!now?.stands, 'C 断掉的路径引用（不做联动时）': dangling };
  }
  {
    const x = await mkI();
    const old = src.fsm.hash(x.base);
    put(x.d, x.rel, `${x.base}\n\n作者刚补了一句。`);
    const facts = [{ statement: '小林取得独自开北库的资格', evidence: '管事当众宣布，准许独自入库的人里添上小林。' }];
    const a = await x.book.call('sync', { chapter: 19, markSynced: true, facts, expectedTextHash: old });
    const rel = '人物/小林.md';
    const h = x.store.hash(rel);
    x.store.write(rel, `${x.store.raw(rel)}\n## 作者手写\n\n别动这一段。\n`);
    const c = x.store.commit([{ rel, section: '开库资格', no: 19, text: '改写' }], { expected: { [rel]: h } });
    out['两边同时改'] = { 'A 拒绝旧版': a.startsWith('［错误］'), 'C 报冲突': !c.ok, '作者新文字还在': x.store.raw(rel).includes('别动这一段') };
  }
  {
    const batch = () => [
      { rel: '物品/北库铜钥.md', section: '保管', no: 26, text: '小周收回。' },
      { rel: '人物/小林.md', section: '开库资格', no: 26, text: '资格照旧。' },
      { rel: '人物/小周.md', section: '经手', no: 26, text: '收回铜钥。' },
    ];
    const run = async (journal) => {
      const x = await mkI();
      try { x.store.commit(batch(), { crashAfter: 1, journal }); } catch { /* 模拟中断 */ }
      return x;
    };
    const n = await run(false);
    const r = await run(true);
    const left = r.store.pending()?.left.length;
    r.store.resume();
    const once = r.store.list().map((f) => r.store.raw(f)).join('');
    for (const b of batch()) r.store.put(b.rel, b);
    const again = r.store.list().map((f) => r.store.raw(f)).join('');
    const u = await run(true);
    u.store.write('物品/北库铜钥.md', `${u.store.raw('物品/北库铜钥.md')}\n## 作者手写\n\n别动。\n`);
    const undo = u.store.rollback();
    // A：一章的记录在一份细纲里。改完细纲、还没落同步指纹时断掉。
    const a = await mkI();
    put(a.d, a.rel, `${a.base}\n\n管事又改口，说小林的资格先停一停，过两天再议，谁也不许再提这件事，连账房的人也要一并瞒住，违者罚一个月工钱。`);
    a.book.project.invalidate();
    const ch = (await a.book.project.listChapters()).find((c) => c.relPath === a.rel);
    const plot = (await a.book.project.listPlots()).find((p) => p.relPath === a.book.project.plotPathForChapter(a.rel));
    out['写到一半中断'] = { 'A 章节状态': src.fresh.freshnessOf(plot.sourceHash, ch), 'A 一章涉及文件': 1, 'C 涉及文件': 3, 'C 无流水时能看出没写完': !!n.store.pending(), 'C 有流水时剩几份': left, 'C 重试不重复': once === again, 'C 撤销保留作者改动': undo.kept.length === 1 && u.store.raw('物品/北库铜钥.md').includes('别动') };
  }
  {
    const x = await mkI();
    const one = await B.buildIndex(x.book.project);
    put(x.d, '.novelwarden/candidates/abc/v1.txt', '候选稿里小林把铜钥扔进河里。');
    x.book.project.invalidate();
    const two = await B.buildIndex(x.book.project);
    const text = (i) => B.topic(i, S.ASK_H.ask, 26).text;
    out['重建与候选稿'] = { 重建一致: text(one) === text(two), 候选稿混入: text(two).includes('扔进河里') };
  }
  // 中途补交一条事实：整节替换，漏带的会没。
  {
    const x = await mkI();
    const two = [{ statement: '小林取得独自开北库的资格', evidence: '准许独自入库的人里添上小林。' }, { statement: '院子里照常点名', evidence: '院子里照常点名。' }];
    await x.book.call('sync', { chapter: 19, markSynced: true, facts: two });
    x.book.project.invalidate();
    const receipt = await x.book.call('sync', { chapter: 19, markSynced: true, facts: [two[0]] });
    x.book.project.invalidate();
    const plot = (await x.book.project.listPlots()).find((p) => p.no === 19);
    out['只补交一条'] = { 剩下几条: src.cont.parseContinuityFacts(plot.sections.连续性事实).length, 回执: receipt.slice(0, 160) };
  }
  return out;
}

(async () => {
  const [what, size, where, only] = process.argv.slice(2);
  const r = what === 'h' ? await runH() : what === 'i' ? await runI() : await runR(Number(size ?? 50), where ?? 'early', only?.split(','));
  process.stdout.write(`${JSON.stringify(r)}\n`, () => process.exit(0));
})().catch((e) => { console.error(e); process.exit(1); });
