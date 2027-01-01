'use strict';
/**
 * C 组原型：`knowledge/<类>/<名>.md`，小节下按「### 第 N 章」写自足的阶段说明。
 * 查询预算、正文兜底与 B 组相同，只有「跨章内容维护在哪」不同。写入按「小节 + 章号」幂等，多份一起提交要记流水。
 */
const fs = require('fs');
const path = require('path');
const { src } = require('./lib');
const { sentences, merge, search } = require('./groupB');

const EV = /〔依据：(.+?)「([\s\S]+?)」〕\s*$/u;

function parseDoc(rel, text) {
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  const list = (k) => (new RegExp(`^${k}: \\[(.*)\\]$`, 'm').exec(fm?.[1] ?? '')?.[1] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const summary = /^summary: (.*)$/m.exec(fm?.[1] ?? '')?.[1] ?? '';
  const doc = { rel, name: path.basename(rel, '.md'), aliases: list('aliases'), related: list('related'), summary, stages: [], undated: [] };
  let section = '';
  let cur;
  for (const line of text.slice(fm ? fm[0].length : 0).split('\n')) {
    const h2 = /^## (.+)$/.exec(line);
    const h3 = /^### 第 (\d+) 章$/.exec(line);
    if (h2) { section = h2[1]; cur = undefined; continue; }
    if (h3) { cur = { section, no: Number(h3[1]), text: '' }; doc.stages.push(cur); continue; }
    if (!line.trim()) continue;
    if (cur) cur.text += (cur.text ? '\n' : '') + line;
    else doc.undated.push({ section, text: line });
  }
  for (const s of doc.stages) {
    const m = EV.exec(s.text);
    if (m) Object.assign(s, { source: m[1], evidence: m[2], body: s.text.slice(0, m.index) });
    else s.body = s.text;
  }
  return doc;
}

function renderDoc(d) {
  const out = ['---', `aliases: [${d.aliases.join(', ')}]`, `related: [${d.related.join(', ')}]`, `summary: ${d.summary}`, '---', ''];
  const sections = [...new Set([...d.undated.map((u) => u.section), ...d.stages.map((s) => s.section)])];
  for (const sec of sections) {
    out.push(`## ${sec}`, '');
    for (const u of d.undated.filter((x) => x.section === sec)) out.push(u.text, '');
    for (const s of d.stages.filter((x) => x.section === sec).sort((a, b) => a.no - b.no)) out.push(`### 第 ${s.no} 章`, s.text, '');
  }
  return out.join('\n');
}

class Store {
  constructor(dir) { this.root = path.join(dir, 'knowledge'); this.journal = path.join(dir, 'knowledge.journal.json'); }
  file(rel) { return path.join(this.root, rel); }
  list() {
    const out = [];
    const walk = (d) => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.md') && out.push(path.relative(this.root, path.join(d, e.name))); };
    walk(this.root);
    return out.sort();
  }
  raw(rel) { return fs.existsSync(this.file(rel)) ? fs.readFileSync(this.file(rel), 'utf8') : ''; }
  hash(rel) { return src.fsm.hash(this.raw(rel)); }
  read(rel) { return parseDoc(rel, this.raw(rel)); }
  write(rel, text) {
    fs.mkdirSync(path.dirname(this.file(rel)), { recursive: true });
    fs.writeFileSync(`${this.file(rel)}.tmp`, text);
    fs.renameSync(`${this.file(rel)}.tmp`, this.file(rel));
  }
  /** 算出改完的样子，不落盘。同一小节同一章再交一次是替换，不追加。 */
  plan(rel, { section, no, text, aliases = [], related = [], summary }) {
    const d = this.read(rel);
    d.aliases = [...new Set([...d.aliases, ...aliases])];
    d.related = [...new Set([...d.related, ...related])];
    if (summary !== undefined) d.summary = summary;
    if (section) {
      d.stages = d.stages.filter((s) => !(s.section === section && s.no === no));
      d.stages.push({ section, no, text });
    }
    return renderDoc(d);
  }
  put(rel, change) { this.write(rel, this.plan(rel, change)); }
  /** 多份一起提交。`crashAfter` 模拟写完第几份时进程没了。`journal=false` 是没有流水的朴素写法。 */
  commit(batch, { crashAfter = Infinity, journal = true, expected = {} } = {}) {
    const moved = batch.map((b) => b.rel).filter((rel) => expected[rel] !== undefined && expected[rel] !== this.hash(rel));
    if (moved.length) return { ok: false, conflicts: [...new Set(moved)], written: [] };
    const written = [];
    if (journal) fs.writeFileSync(this.journal, JSON.stringify({ batch, done: [], before: Object.fromEntries(batch.map((b) => [b.rel, this.raw(b.rel)])) }));
    for (const b of batch) {
      if (written.length >= crashAfter) throw Object.assign(new Error('模拟中断'), { written });
      this.put(b.rel, b);
      written.push(b.rel);
      if (journal) {
        const j = JSON.parse(fs.readFileSync(this.journal, 'utf8'));
        j.done = written.map((rel) => ({ rel, after: this.hash(rel) }));
        fs.writeFileSync(this.journal, JSON.stringify(j));
      }
    }
    if (journal) fs.rmSync(this.journal);
    return { ok: true, conflicts: [], written };
  }
  pending() {
    if (!fs.existsSync(this.journal)) return undefined;
    const j = JSON.parse(fs.readFileSync(this.journal, 'utf8'));
    return { ...j, left: j.batch.slice(j.done.length) };
  }
  resume() {
    const p = this.pending();
    if (!p) return [];
    for (const b of p.left) this.put(b.rel, b);
    fs.rmSync(this.journal);
    return p.left.map((b) => b.rel);
  }
  /** 撤销没做完的那一批；写完之后又被别人改过的不动，报出来。 */
  rollback() {
    const p = this.pending();
    if (!p) return { restored: [], kept: [] };
    const restored = [];
    const kept = [];
    for (const d of p.done) {
      if (this.hash(d.rel) !== d.after) { kept.push(d.rel); continue; }
      p.before[d.rel] ? this.write(d.rel, p.before[d.rel]) : fs.rmSync(this.file(d.rel));
      restored.push(d.rel);
    }
    fs.rmSync(this.journal);
    return { restored, kept };
  }
}

/** 目录。`gated=false` 照设计稿初版直接给别名、简介、关联；`gated=true` 只给名字，其余等有起点再给。 */
function directory(store, before, { gated = true } = {}) {
  return store.list().map((rel) => store.read(rel)).filter((d) => !gated || d.undated.length || d.stages.some((s) => s.no < before))
    .map((d) => `- ${d.rel.replace(/\.md$/, '')}${gated ? '' : `（${d.aliases.join('、')}）${d.summary} → ${d.related.join('、')}`}`).join('\n');
}

function buildIndexC(store, bodies) {
  const t0 = process.hrtime.bigint();
  const docs = store.list().map((rel) => store.read(rel));
  const stages = docs.flatMap((d) => d.stages.map((s) => ({ ...s, doc: d })));
  const sents = bodies.flatMap((b) => sentences(b.body).map((text) => ({ no: b.no, text })));
  return {
    docs, stages, sents,
    idx: src.lex.createLexIndex(stages.map((s, i) => ({ id: String(i), text: `${s.doc.name} ${s.section} ${s.text}` }))),
    sentIdx: src.lex.createLexIndex(sents.map((s, i) => ({ id: String(i), text: s.text }))),
    buildMs: Number(process.hrtime.bigint() - t0) / 1e6,
  };
}

function topicC(index, query, before, { maxChars = 6000, maxDocs = 3, relevant = 60, latest = 20 } = {}) {
  const named = index.docs.filter((d) => [d.name, ...d.aliases].some((n) => n.length >= 2 && query.includes(n)));
  const aliases = named.flatMap((d) => [d.name, ...d.aliases]).join(' ');
  const score = new Map(named.map((d) => [d, 1000]));
  const hits = search(index.idx, index.stages.map((s) => ({ s, no: s.no })), query, aliases, before);
  for (const h of hits) score.set(h.s.doc, Math.max(score.get(h.s.doc) ?? 0, 0) + h.score / 10);
  const docs = [...score].sort((a, b) => b[1] - a[1]).slice(0, maxDocs).map(([d]) => d);
  const body = search(index.sentIdx, index.sents, query, aliases, before);
  const pick = merge(body, relevant, latest);
  const rel = new Map(hits.map((h, i) => [h.s, i]));
  const cand = [];
  docs.forEach((d, di) => {
    for (const sec of new Set(d.stages.map((s) => s.section))) {
      const seen = d.stages.filter((s) => s.section === sec && s.no < before).sort((a, b) => b.no - a.no);
      seen.forEach((s, i) => cand.push({ d, s, latest: i === 0, pri: di * 2 + (i === 0 ? 0 : 1) + (rel.has(s) ? -0.5 : 0) + Math.min(i, 50) / 100 }));
    }
  });
  cand.sort((a, b) => a.pri - b.pri);
  const items = [];
  let used = 200;
  const take = (list, render, cap) => { const out = []; for (const x of list) { const t = render(x); if (used + t.length + 1 > cap) continue; used += t.length + 1; out.push({ x, t }); } return out; };
  const a = take(cand, ({ d, s, latest }) => `- ${d.name}·${s.section} 第 ${s.no} 章${latest ? '（最近）' : ''}：${s.text}`, maxChars * 0.55);
  const b = take(pick, (r) => `- 第 ${r.no} 章：${r.text}`, maxChars);
  a.sort((x, y) => x.x.s.no - y.x.s.no);
  b.sort((x, y) => x.x.no - y.x.no);
  items.push(...a.map((x) => ({ no: x.x.s.no, text: x.t })), ...b.map((x) => ({ no: x.x.no, text: x.t })));
  const loose = docs.reduce((n, d) => n + d.undated.length, 0);
  return { text: [`# ${query} · 第 ${before} 章之前`, '## 文档阶段（越往下越近）', ...a.map((x) => x.t), '## 正文原句', ...b.map((x) => x.t), `（文档 ${docs.length} 份，阶段列 ${a.length} / ${cand.length}，正文列 ${b.length} / 相关 ${body.length}${loose ? `；${loose} 句未分期没列` : ''}）`].join('\n'), items };
}

const affectedC = (index, chapterPath, nowText) => index.stages.filter((s) => s.source === chapterPath).map((s) => ({ doc: s.doc.rel, section: s.section, no: s.no, evidence: s.evidence, stands: src.cont.evidenceStands(nowText, s.evidence) }));

module.exports = { Store, parseDoc, renderDoc, directory, buildIndexC, topicC, affectedC };
