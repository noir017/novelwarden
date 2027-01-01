'use strict';
/** P0 实验共用：打包源码、造合成工程、调现有工具、量返回。只写临时目录，不调模型。 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ROOT, loadBundle } = require('../../tests/helpers/load');
const { makeFakeHost } = require('../../tests/helpers/fakeHost');

const src = loadBundle({
  host: './src/core/host.ts',
  project: './src/core/model/project.ts',
  fsm: './src/core/model/fs.ts',
  cont: './src/core/model/continuity.ts',
  cast: './src/core/model/castState.ts',
  slice: './src/core/model/slice.ts',
  lex: './src/core/model/lexSearch.ts',
  quote: './src/core/model/quote.ts',
  fresh: './src/core/model/syncFresh.ts',
  lore: './src/core/model/loreFile.ts',
  review: './src/core/views/continuityReview.ts',
  ws: './src/core/workspace/index.ts',
  tools: './src/core/tools/novel/index.ts',
  db: './src/core/runtime/db.ts',
});
src.host.initHost(makeFakeHost({ settings: () => ({}) }).host);

const pad = (n) => String(n).padStart(3, '0');
const temps = [];
function tempDir(tag) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `nw-p0-${tag}-`));
  temps.push(d);
  return d;
}
function cleanup() {
  for (const d of temps.splice(0)) {
    src.db.closeDb?.(d);
    fs.rmSync(d, { recursive: true, force: true });
  }
}
process.on('exit', cleanup);

function put(dir, rel, text) {
  const f = path.join(dir, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text, 'utf8');
}

/**
 * chapters: [{ no, title?, body, state?: string[], facts?: [{statement,evidence}], lore?: string[], synced?, volume?, plan? }]
 * cards / lore: [{ name, category?, aliases|keywords, body, changes? }]
 */
async function writeBook(dir, { chapters, cards = [], lore = [] }) {
  await new src.ws.Workspace(src.project.NovelProject.open(dir)).initializeProject({ title: '合成样书', author: '测试' });
  for (const c of chapters) {
    const name = `${c.volume ? `${c.volume}/` : ''}${pad(c.no)}-${c.title ?? `第${c.no}回`}`;
    if (c.body) put(dir, `chapters/${name}.txt`, c.body);
    const fm = c.body && c.synced !== false ? `sourceHash: ${src.fsm.hash(c.body.trim())}\n` : '';
    put(
      dir,
      `.novelwarden/summaries/${name}.md`,
      `---\n${fm}---\n\n## 梗概\n\n${c.plan ?? '日常。'}\n\n## 出场人物\n\n${(c.people ?? ['小林', '小周']).join('、')}\n\n## 关键事件\n\n- ${c.plan ?? '日常'}\n\n` +
        `## 状态变更\n\n${(c.state ?? []).map((s) => `- ${s}`).join('\n') || '无'}\n\n## 连续性事实\n\n${src.cont.renderContinuityFacts(c.facts ?? []) || '（待补充）'}\n\n` +
        `## 设定\n\n${(c.lore ?? []).map((s) => `- ${s}`).join('\n') || '无'}\n`
    );
  }
  for (const c of cards) {
    put(dir, `.novelwarden/characters/${c.name}.md`, `---\naliases: [${(c.aliases ?? []).join(', ')}]\ntags: [主角]\n---\n\n## 身份\n\n${c.body}\n${c.changes ? `\n## 变化\n\n${c.changes}\n` : ''}`);
  }
  for (const c of lore) {
    put(dir, `.novelwarden/lore/${c.category ?? '物品'}/${c.name}.md`, `---\nkeywords: [${(c.keywords ?? []).join(', ')}]\n---\n\n## 概要\n\n${c.body}\n${c.changes ? `\n## 变化\n\n${c.changes}\n` : ''}${c.hidden ? `\n## 暗设\n\n${c.hidden}\n` : ''}`);
  }
}

function openBook(dir) {
  const project = src.project.NovelProject.open(dir);
  const ctx = {
    project,
    workspace: new src.ws.Workspace(project),
    drafts: { get: () => undefined, put: () => {}, bySession: () => [] },
    sessionId: 'p0',
    signal: new AbortController().signal,
    usage: { calls: 0, record(n) { this.calls += n; } },
    report: () => {},
    onDelta: () => {},
  };
  const call = async (name, args) => {
    const def = src.tools.NOVEL_TOOLS.find((t) => t.name === name);
    const bad = def.check?.(args);
    const r = bad ? { text: '', error: bad } : await def.run(ctx, args);
    return r.error ? `［错误］${r.error}` : r.text;
  };
  return { dir, project, ctx, call };
}

const has = (text, needle) => src.quote.normalizeQuote(text).includes(src.quote.normalizeQuote(needle));
const clip = (text, n) => (text.length > n ? text.slice(0, n) : text);

module.exports = { ROOT, src, pad, tempDir, put, writeBook, openBook, has, clip, cleanup };
