#!/usr/bin/env node
'use strict';
/**
 * P0 实书实验（只读书稿副本，不调模型）。书稿、题目、逐题结果都只放本地，公开报告只写汇总。
 *   node scripts/eval-knowledge/run-book.js ask    <书稿副本> <题目.json> [dev|hold]
 *   node scripts/eval-knowledge/run-book.js mutate <书稿副本>
 *   node scripts/eval-knowledge/run-book.js upkeep <书稿副本>
 * 题目：[{ id, set, before, ask, terms[], gold: [{ ch, q, key? }], say: [细纲里讲同一件事的原话] }]
 */
const fs = require('fs');
const { src, tempDir, openBook, has } = require('./lib');
const B = require('./groupB');
const C = require('./groupC');

/** 机械转换：每条记录只归一份文档（行首的人，否则最先提到的那个主题），别处靠关联。不补、不纠错。 */
function convert(data, store) {
  const byName = data.topics.flatMap((t) => [t.name, ...t.aliases].filter((n) => n.length >= 2).map((n) => ({ n, t })));
  const home = (r) => {
    const own = data.topics.find((t) => t.name === r.topic || (r.name && [t.name, ...t.aliases].includes(r.name)));
    if (own) return own;
    return byName.map((x) => ({ ...x, at: r.text.indexOf(x.n) })).filter((x) => x.at >= 0).sort((a, b) => a.at - b.at || b.n.length - a.n.length)[0]?.t;
  };
  const docs = new Map();
  const touched = new Map();
  for (const r of data.records) {
    const t = home(r);
    const rel = t ? `${t.kind}/${t.name}.md` : '未归类.md';
    if (!docs.has(rel)) docs.set(rel, { rel, aliases: t?.aliases ?? [], related: [], summary: '', stages: new Map(), undated: data.undated.filter((u) => t && u.topic === t.name).map((u) => ({ section: '底稿', text: u.text })) });
    const sec = { 事实: '事实', 状态: '处境', 设定: '设定', 变化: '变化' }[r.kind];
    const key = `${sec}|${r.no}`;
    const d = docs.get(rel);
    d.stages.set(key, { section: sec, no: r.no, text: [d.stages.get(key)?.text, `${r.text}${r.evidence ? `〔依据：${r.chapter}「${r.evidence}」〕` : ''}`].filter(Boolean).join('\n') });
    if (r.kind !== '变化') touched.set(r.no, (touched.get(r.no) ?? new Set()).add(rel));
  }
  for (const d of docs.values()) store.write(d.rel, C.renderDoc({ ...d, stages: [...d.stages.values()] }));
  return { touched, sizes: [...docs.keys()].map((rel) => store.raw(rel).length).sort((a, b) => b - a) };
}

/** 现有搜索只改一件事：超限时留近的、丢远的。命中、每份四条、总共四十条都照旧。 */
async function newestFirst(book, pattern, to) {
  const hits = [];
  for (let offset = 0; ; offset += 40) {
    const t = await book.call('search', { pattern, to, offset });
    hits.push(...t.split('\n').filter((l) => /^(chapter|plot):/.test(l)));
    if (!t.includes('接着看传 offset')) break;
  }
  const per = new Map();
  return hits.reverse().filter((l) => { const k = l.split('#')[0]; per.set(k, (per.get(k) ?? 0) + 1); return per.get(k) <= 4; }).slice(0, 40).join('\n');
}

async function ask(book, file, set) {
  const qs = JSON.parse(fs.readFileSync(file, 'utf8')).filter((q) => !set || q.set === set);
  const ib = await B.buildIndex(book.project);
  const store = new C.Store(tempDir('book-c'));
  convert(ib, store);
  const ic = C.buildIndexC(store, ib.bodies);
  const rows = [];
  for (const q of qs) {
    const key = q.gold.find((g) => g.key);
    const see = (text) => ({ 原句: has(text, key.q), 记录: (q.say ?? []).some((s) => has(text, s)), 误导: (q.misleading ?? []).some((s) => has(text, s)), 字数: text.length });
    const brief = await book.call('brief', { chapter: q.before });
    const search = [];
    for (const t of q.terms) search.push(await book.call('search', { pattern: t, to: q.before - 1 }));
    const near = [];
    for (const t of q.terms) near.push(await newestFirst(book, t, q.before - 1));
    rows.push({
      id: q.id, set: q.set, recorded: q.recorded,
      'A 简报': see(brief), 'A 搜索': see(search.join('\n')), 'A 搜索近的优先': see(near.join('\n')), 'A 往返': 1 + q.terms.length,
      'A 搜索被截': search.some((s) => s.includes('因超上限丢弃')),
      B: see(B.topic(ib, q.ask, q.before).text), C: see(C.topicC(ic, q.ask, q.before).text),
      'B 加搜索词': see(B.topic(ib, `${q.ask} ${q.terms.join(' ')}`, q.before).text), 'C 加搜索词': see(C.topicC(ic, `${q.ask} ${q.terms.join(' ')}`, q.before).text),
      'B 只给记录': see(B.topic({ ...ib, sentIdx: src.lex.createLexIndex([]), sents: [] }, q.ask, q.before).text),
    });
  }
  const ok = (v) => v.原句 || v.记录;
  const sum = (f) => `${rows.filter(f).length}/${rows.length}`;
  const avg = (f) => Math.round(rows.reduce((n, r) => n + f(r), 0) / rows.length);
  return {
    rows,
    汇总: {
      'A 简报': sum((r) => ok(r['A 简报'])), 'A 搜索': sum((r) => ok(r['A 搜索'])), 'A 搜索近的优先': sum((r) => ok(r['A 搜索近的优先'])), 'A 合计': sum((r) => ok(r['A 简报']) || ok(r['A 搜索'])),
      'A 简报 + 搜索近的优先': sum((r) => ok(r['A 简报']) || ok(r['A 搜索近的优先'])),
      B: sum((r) => ok(r.B)), 'B 只给记录': sum((r) => ok(r['B 只给记录'])), C: sum((r) => ok(r.C)),
      'B 加搜索词': sum((r) => ok(r['B 加搜索词'])), 'C 加搜索词': sum((r) => ok(r['C 加搜索词'])),
      '搜索近的优先 + B 只给记录': sum((r) => ok(r['A 搜索近的优先']) || ok(r['B 只给记录'])),
      'A 简报 + B': sum((r) => ok(r['A 简报']) || ok(r.B)), 'A 简报 + C': sum((r) => ok(r['A 简报']) || ok(r.C)),
      平均字数: { 'A 简报': avg((r) => r['A 简报'].字数), 'A 搜索': avg((r) => r['A 搜索'].字数), B: avg((r) => r.B.字数), C: avg((r) => r.C.字数) }, 'A 平均往返': rows.reduce((n, r) => n + r['A 往返'], 0) / rows.length,
      'A 搜索被截的题': sum((r) => r['A 搜索被截']),
    },
  };
}

/** 每条带原句的事实各改三次：句中加否定、段后加反转、只换标点。看引文核对与章节状态各报不报。 */
async function mutate(book) {
  const data = await B.collect(book.project);
  const names = data.topics.flatMap((t) => [t.name, ...t.aliases]);
  const body = new Map(data.bodies.map((b) => [b.relPath, b.body]));
  const out = {};
  const kinds = {
    句中加否定: (b, q) => { const m = Math.floor(q.length / 2); return b.replace(q, () => `${q.slice(0, m)}没有${q.slice(m)}`); },
    句后加反转: (b, q) => b.replace(q, () => `${q}这话后来证明是假的。`),
    只换标点: (b, q) => b.replace(q, () => q.replace(/，/g, '、')),
  };
  for (const [kind, edit] of Object.entries(kinds)) {
    const n = { 条数: 0, 引文报失效: 0, 章节仍算同步: 0, 引文没报且章节仍算同步: 0 };
    for (const r of data.records.filter((x) => x.kind === '事实' && x.evidence)) {
      const b = body.get(r.chapter);
      const now = edit(b, r.evidence);
      if (now === b) continue;
      n.条数++;
      const lost = !src.cont.evidenceStands(now, r.evidence);
      const minor = src.fresh.isMinorEdit(src.fresh.measureEdit(b.trim(), now.trim(), names));
      n.引文报失效 += lost; n.章节仍算同步 += minor; n.引文没报且章节仍算同步 += !lost && minor;
    }
    out[kind] = n;
  }
  const [cards, plots, chapters] = await Promise.all([book.project.listCharacters(), book.project.listPlots(), book.project.listChapters()]);
  const people = cards.map((c) => ({ names: [c.name, ...c.aliases] }));
  const sources = plots.filter((p) => src.fresh.isSynced(p.sourceHash, chapters.find((c) => book.project.plotPathForChapter(c.relPath) === p.relPath)));
  const f = { 事实: 0, 有后续: 0, 候选超过两句: 0, 最近一句被截掉: 0 };
  for (const r of data.records.filter((x) => x.kind === '事实')) {
    const all = src.cont.findFactFollowUps(r.text, r.no, Infinity, people, sources, { max: 999 }).hits;
    const two = src.cont.findFactFollowUps(r.text, r.no, Infinity, people, sources).hits;
    f.事实++; f.有后续 += two.length > 0; f.候选超过两句 += all.length > 2;
    f.最近一句被截掉 += all.length > 2 && all[all.length - 1].chapter > two[two.length - 1].chapter;
  }
  return { 改动: out, 后续变化: f };
}

async function upkeep(book) {
  const data = await B.collect(book.project);
  const { touched, sizes } = convert(data, new C.Store(tempDir('book-u')));
  const fan = [...touched.values()].map((s) => s.size).sort((a, b) => a - b);
  const grams = (t) => src.cont.textBigrams(t);
  let states = 0;
  let covered = 0;
  for (const s of data.records.filter((r) => r.kind === '状态')) {
    const g = [...grams(s.text)];
    const best = Math.max(0, ...data.records.filter((r) => r.kind === '事实' && r.no === s.no).map((r) => { const h = grams(`${r.text}`); return g.filter((x) => h.has(x)).length / g.length; }));
    states++; covered += best >= 0.5;
  }
  const facts = [...touched.keys()].map((no) => data.records.filter((r) => r.no === no && r.kind === '事实').reduce((n, r) => n + r.text.length + (r.evidence?.length ?? 0), 0)).sort((a, b) => a - b);
  const mid = (a) => a[Math.floor(a.length / 2)];
  return {
    章数: fan.length, '现状每章要改的文件': 1, '统一文档每章要改的文件': { 中位: mid(fan), 最多: fan[fan.length - 1], 平均: Number((fan.reduce((a, b) => a + b, 0) / fan.length).toFixed(1)) },
    文档字数: { 份数: sizes.length, 最大三份: sizes.slice(0, 3), 中位: mid(sizes) },
    状态与事实重复: { 状态句: states, 与同章事实重合过半: covered }, '改一条事实要重交的字数（中位 / 最多）': [mid(facts), facts[facts.length - 1]],
  };
}

(async () => {
  const [what, dir, file, set] = process.argv.slice(2);
  const book = openBook(dir);
  const r = what === 'ask' ? await ask(book, file, set) : what === 'mutate' ? await mutate(book) : await upkeep(book);
  process.stdout.write(`${JSON.stringify(r)}\n`, () => process.exit(0));
})().catch((e) => { console.error(e); process.exit(1); });
