'use strict';
/**
 * B 组原型：文件与写入规则一个字不改，只把散在各处的记录按主题聚到一次查询里。索引只在内存，随时可重建。
 *
 * 与现有 `findFactFollowUps` 的关键差别：先按相关度圈候选，再**同时**保留最相关的和最近的，截断数照实说。
 */
const { src } = require('./lib');

const sentences = (t) => t.split(/(?<=[。！？!?])(?![”」』])|(?<=[。！？!?][”」』])|\n+/u).map((s) => s.trim()).filter((s) => s.length >= 4);

/** 全书记录：每条带章号、来处与（有的话）原句。卡片、设定的底稿没有章号，单列 `undated`。 */
async function collect(project) {
  const [chapters, plots, cards, lore] = await Promise.all([project.listChapters(), project.listPlots(), project.listCharacters(), project.listLore()]);
  const byPath = new Map(plots.map((p) => [p.relPath, p]));
  const records = [];
  const undated = [];
  const bodies = [];
  const written = new Set(chapters.filter((c) => c.wordCount).map((c) => project.plotPathForChapter(c.relPath)));
  // 还没写正文的计划只用来查影响面，绝不当成已经发生的事。
  const plans = plots.filter((p) => !written.has(p.relPath)).map((p) => ({ no: p.no, file: p.relPath, kind: '计划', text: [p.sections.梗概, p.sections.关键事件, p.sections.状态变更].filter(Boolean).join(' ') }));
  for (const ch of chapters) {
    if (!ch.wordCount) continue;
    const body = await project.readChapterText(ch);
    bodies.push({ no: ch.order, relPath: ch.relPath, body });
    const plot = byPath.get(project.plotPathForChapter(ch.relPath));
    if (!plot || !src.fresh.isSynced(plot.sourceHash, ch)) continue;
    const base = { no: ch.order, chapter: ch.relPath, file: plot.relPath };
    for (const f of src.cont.parseContinuityFacts(plot.sections.连续性事实 ?? '')) {
      records.push({ ...base, kind: '事实', text: f.statement, evidence: f.evidence, stands: !f.evidence || src.cont.evidenceStands(body, f.evidence) });
    }
    for (const c of src.cast.stateClausesBetween([{ no: ch.order, sections: plot.sections }], 0, Infinity)) {
      records.push({ ...base, kind: '状态', name: c.name, text: `${c.name ? `${c.name}：` : ''}${c.text}` });
    }
    for (const l of (plot.sections.设定 ?? '').split('\n').map((x) => x.replace(/^\s*-\s*/, '').trim())) {
      if (l && l !== '无') records.push({ ...base, kind: '设定', text: l });
    }
  }
  const topics = [];
  const addTopic = (kind, name, aliases, doc, file) => {
    topics.push({ kind, name, aliases: aliases.filter(Boolean), file });
    for (const c of src.slice.parseChanges(doc.changes).changes) {
      records.push({ no: c.chapter, file, kind: '变化', topic: name, text: `${name}${c.section ? `·${c.section}` : ''}：${c.text}` });
    }
    for (const s of doc.base) for (const t of sentences(s.text)) undated.push({ file, topic: name, text: t });
  };
  for (const c of cards) addTopic('人物', c.name, c.aliases, src.slice.cardDoc(c), c.relPath);
  for (const l of lore) addTopic(l.category || '设定', l.title, l.keywords, src.slice.bodyDoc(l.body), l.relPath);
  return { records, undated, bodies, topics, plans };
}

async function buildIndex(project) {
  const t0 = process.hrtime.bigint();
  const data = await collect(project);
  const recIdx = src.lex.createLexIndex(data.records.map((r, i) => ({ id: String(i), text: `${r.text}${r.evidence ? ` ${r.evidence}` : ''}` })));
  const sents = data.bodies.flatMap((b) => sentences(b.body).map((text) => ({ no: b.no, text })));
  const sentIdx = src.lex.createLexIndex(sents.map((s, i) => ({ id: String(i), text: s.text })));
  return { ...data, recIdx, sents, sentIdx, buildMs: Number(process.hrtime.bigint() - t0) / 1e6 };
}

/** 问句里点到的人和物，以及它们的全部叫法。 */
function expand(index, query) {
  const topics = index.topics.filter((t) => [t.name, ...t.aliases].some((n) => n.length >= 2 && query.includes(n)));
  return { query: [query, ...topics.flatMap((t) => [t.name, ...t.aliases])].join(' '), topics, aliases: topics.flatMap((t) => [t.name, ...t.aliases]).join(' ') };
}

/** 问句原话为主，别名只加三成分：一个条目常有十来个别名，并在一起查会把真正问的那个词淹掉。 */
function search(idx, rows, query, aliases, before) {
  const score = new Map();
  for (const h of idx.search(query, { minTerms: 1 })) score.set(h.id, h.score);
  if (aliases) for (const h of idx.search(aliases, { minTerms: 1 })) score.set(h.id, (score.get(h.id) ?? 0) + h.score * 0.3);
  return [...score].map(([id, sc]) => ({ ...rows[Number(id)], score: sc })).filter((r) => r.no < before).sort((x, y) => y.score - x.score || y.no - x.no).map((r, rank) => ({ ...r, rank }));
}

/** 最相关的 `relevant` 条，加上够相关（不低于最高分三成五）的里面最近的 `latest` 条；两边交错排装箱先后。 */
const merge = (ranked, relevant, latest) => {
  const floor = (ranked[0]?.score ?? 0) * 0.35;
  const near = ranked.filter((r) => r.score >= floor).sort((a, b) => b.no - a.no || a.rank - b.rank).slice(0, latest);
  const out = [];
  const seen = new Set();
  for (let i = 0; i < Math.max(relevant, latest); i++) for (const r of [i < relevant ? ranked[i] : undefined, near[i]]) if (r && !seen.has(r)) { seen.add(r); out.push(r); }
  return out.map((r, order) => ({ ...r, order }));
};

/**
 * 按主题读：只看第 `before` 章之前。先给记录（按章升序，末尾是最近的），再给正文原句兜底。
 * 没有章号的底稿不混进来，只报有几句。
 */
function topic(index, query, before, { maxChars = 6000, relevant = 60, latest = 20 } = {}) {
  const { topics, aliases } = expand(index, query);
  const recs = search(index.recIdx, index.records, query, aliases, before);
  const body = search(index.sentIdx, index.sents, query, aliases, before);
  const pickedR = merge(recs, relevant, latest);
  const pickedB = merge(body, relevant, latest);
  const lines = [`# ${query} · 第 ${before} 章之前`, topics.length ? `主题：${topics.map((t) => t.name).join('、')}` : '主题：没有对上已有条目'];
  const items = [];
  const block = (title, list, render, cap) => {
    const room = (s) => lines.join('\n').length + s.length + 120 < cap;
    lines.push(title);
    const shown = [];
    for (const r of [...list].sort((a, b) => a.order - b.order)) {
      const s = render(r);
      if (room(shown.map((x) => x.s).join('\n') + s)) shown.push({ r, s });
    }
    shown.sort((a, b) => a.r.no - b.r.no);
    lines.push(...shown.map((x) => x.s));
    items.push(...shown.map((x) => x.r));
    return shown.length;
  };
  const a = block('## 记录（越往下越近）', pickedR, (r) => `- 第 ${r.no} 章 ${r.kind}：${r.text}${r.evidence ? `〔${r.stands ? '原句' : '待核，原句已不在'}：「${r.evidence}」〕` : ''}`, maxChars * 0.55);
  const b = block('## 正文原句', pickedB, (r) => `- 第 ${r.no} 章：${r.text}`, maxChars);
  const loose = index.undated.filter((u) => topics.some((t) => t.name === u.topic)).length;
  lines.push(`（记录列 ${a} / 相关 ${recs.length}，正文列 ${b} / 相关 ${body.length}${loose ? `；另有 ${loose} 句底稿没写章号，没列` : ''}）`);
  return { text: lines.join('\n'), items };
}

/** 反查：某一章改了以后，哪些记录直接引用它、哪些只是同主题的后文。两张清单分开给。 */
function affected(index, no, chapterPath, baseText, nowText) {
  const direct = index.records.filter((r) => r.chapter === chapterPath && r.evidence).map((r) => ({ ...r, stands: src.cont.evidenceStands(nowText, r.evidence) }));
  const hunks = src.fresh.measureEdit(baseText, nowText, []).hunks;
  const near = hunks.map((h) => ({ before: around(baseText, h.at, h.removed.length), after: around(nowText, nowText.indexOf(h.inserted, Math.max(0, h.at - 4)), h.inserted.length) }));
  const q = near.map((n) => `${n.before} ${n.after}`).join(' ');
  const own = index.records.filter((r) => r.chapter === chapterPath).map((r) => r.text).join(' ');
  const pool = [...index.records, ...index.plans].filter((r) => r.no > no);
  const later = src.lex.createLexIndex(pool.map((r, i) => ({ id: String(i), text: r.text }))).search(expand(index, `${q} ${own}`).query, { minTerms: 2 }).map((h) => pool[Number(h.id)]);
  return { direct, diff: near, candidates: later.slice(0, 20) };
}
function around(t, at, len) {
  if (at < 0) return '';
  const a = t.lastIndexOf('\n', Math.max(0, at - 1)) + 1;
  const b = t.indexOf('\n', at + len);
  return t.slice(a, b < 0 ? t.length : b);
}

module.exports = { buildIndex, topic, affected, collect, expand, merge, search, sentences };
