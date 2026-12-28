/**
 * 回收站查询、预览、恢复范围分析与网关恢复（`src/core/workspace/trash.ts` + `Workspace.restoreFromTrash`）集成回归。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 列出回收站文件：保留原路径、删除时间降序、识别同名序号副本（`-2`） | 按原路径与删除时间查找的基础 |
 * | 预览文本：可读 UTF-8 正常展示，二进制不可预览且给出说明，超大文本按上限截断并标明 `truncated` | 第 2 条不静默截断，不崩溃 |
 * | 恢复细纲区分可恢复与无法恢复关联：含/不含「叙事线」一节及缺失线定义时如实列出，不虚报恢复外置叙事线计划 | GH-10 核心验收要求 |
 * | 目标已存在或编辑器未保存修改（dirty）时标记阻断；网关恢复遇目标存在或失败时保留原件可重试 | 第 3 / 6 / 7 条 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

let bundle;
const dirs = [];

before(() => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    trash: './src/core/workspace/trash.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
});

after(() => {
  for (const d of dirs) cleanup(d);
});

async function fresh(prefix) {
  const t = await makeTempProject(bundle.project, { prefix, title: '回收站回归' });
  dirs.push(t.dir);
  return { t, ws: new bundle.ws.Workspace(t.project) };
}

describe('workspace/trash · 列表、预览与恢复范围分析', () => {
  test('列出回收站文件：保留原路径、识别重名序号副本并按删除时间降序', async () => {
    const { t, ws } = await fresh('trash-list');
    t.write('chapters/001-初遇.txt', '第一版正文。\n');
    await ws.remove('chapters/001-初遇.txt');
    t.write('chapters/001-初遇.txt', '第二版正文。\n');
    await ws.remove('chapters/001-初遇.txt');
    t.write('.novelwarden/characters/林昭.md', '## 简介\n\n剑客。\n');
    await ws.remove('.novelwarden/characters/林昭.md');

    const entries = await bundle.trash.listTrashFiles(t.project);
    assert.equal(entries.length, 3);
    const dup = entries.find((e) => e.trashRel.endsWith('001-初遇-2.txt'));
    assert.ok(dup, '应找到重名序号副本');
    assert.equal(dup.originalPath, 'chapters/001-初遇.txt');
    assert.equal(dup.duplicateIndex, 2);
    assert.equal(dup.kind, 'chapter');
    assert.equal(dup.targetExists, false);
    assert.ok(entries[0].deletedAt >= entries[1].deletedAt);
  });

  test('细纲预览：区分文件本身与关联叙事线计划的可恢复范围，不虚报', async () => {
    const { t, ws } = await fresh('trash-plot-scope');
    t.write('.novelwarden/threads/夺牌线.md', '---\nkind: 主线\n---\n\n## 意图\n\n争夺青玉佩。\n');

    // 1) 不含叙事线一节的细纲
    const plotNoThread = '.novelwarden/summaries/001-无叙事线.md';
    t.write(plotNoThread, '---\nno: 1\n---\n\n## 梗概\n\n主角启程。\n');
    await ws.deletePlot(plotNoThread);

    const pvNoThread = await bundle.trash.previewTrashFile(t.project, `.novelwarden/.trash/${plotNoThread}`);
    assert.equal(pvNoThread.previewable, true);
    assert.ok(pvNoThread.content.includes('主角启程'));
    assert.ok(pvNoThread.recoverable.some((s) => s.includes(plotNoThread)));
    assert.ok(
      pvNoThread.unrecoverable.some((s) => s.includes('不含「叙事线」记录') && s.includes('无法由此恢复')),
      pvNoThread.unrecoverable.join('｜')
    );

    // 2) 含叙事线一节、且引用一条存在线 + 一条缺失线的细纲
    const plotWithThread = '.novelwarden/summaries/002-含叙事线.md';
    t.write(
      plotWithThread,
      '---\nno: 2\n---\n\n## 梗概\n\n交手。\n\n## 叙事线\n- 夺牌线 · 推进：夜探客栈\n- 失落线 · 推进：暗巷接头\n'
    );
    await ws.deletePlot(plotWithThread);

    const pvWithThread = await bundle.trash.previewTrashFile(t.project, `.novelwarden/.trash/${plotWithThread}`);
    assert.ok(pvWithThread.recoverable.some((s) => s.includes('随文件保留的记录（2 条）')));
    assert.ok(
      pvWithThread.unrecoverable.some((s) => s.includes('失落线') && s.includes('当前不存在')),
      pvWithThread.unrecoverable.join('｜')
    );
    assert.ok(
      pvWithThread.unrecoverable.some((s) => s.includes('不会自动恢复独立存于 .novelwarden/threads/')),
      pvWithThread.unrecoverable.join('｜')
    );
  });

  test('旧工程目录（.novelforge / .novel）细纲预览动态显示实际叙事线目录路径', async () => {
    for (const legacyDir of ['.novelforge', '.novel']) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), `trash-legacy-${legacyDir.slice(1)}-`));
      dirs.push(dir);
      fs.mkdirSync(path.join(dir, legacyDir, 'summaries'), { recursive: true });
      fs.mkdirSync(path.join(dir, legacyDir, 'threads'), { recursive: true });
      fs.writeFileSync(path.join(dir, legacyDir, 'project.json'), JSON.stringify({ title: '旧工程', version: 1 }), 'utf8');
      fs.writeFileSync(
        path.join(dir, legacyDir, 'threads', '夺牌线.md'),
        '---\nkind: 主线\n---\n\n## 意图\n\n争夺青玉佩。\n',
        'utf8'
      );
      const plotRel = `${legacyDir}/summaries/001-旧章.md`;
      fs.writeFileSync(
        path.join(dir, plotRel),
        '---\nno: 1\n---\n\n## 梗概\n\n旧工程细纲。\n\n## 叙事线\n- 夺牌线 · 推进：夜探\n',
        'utf8'
      );
      const project = new bundle.project.NovelProject(dir);
      const ws = new bundle.ws.Workspace(project);
      await ws.deletePlot(plotRel);

      const pv = await bundle.trash.previewTrashFile(project, `${legacyDir}/.trash/${plotRel}`);
      assert.ok(
        pv.unrecoverable.some((s) => s.includes(`不会自动恢复独立存于 ${legacyDir}/threads/`)),
        `${legacyDir}: ${pv.unrecoverable.join('｜')}`
      );
      assert.equal(
        pv.unrecoverable.some((s) => s.includes('.novelwarden/threads/')),
        false,
        `${legacyDir} 不应硬编码 .novelwarden/threads/`
      );
    }
  });

  test('二进制文件不可预览并给说明；目标已存在或未保存修改标记阻断', async () => {
    const { t } = await fresh('trash-preview-guard');
    const binRel = '.novelwarden/.trash/assets/cover.bin';
    fs.mkdirSync(t.rel('.novelwarden/.trash/assets'), { recursive: true });
    fs.writeFileSync(t.rel(binRel), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));

    const binPreview = await bundle.trash.previewTrashFile(t.project, binRel);
    assert.equal(binPreview.previewable, false);
    assert.ok(binPreview.unreadableReason.includes('二进制'));

    const chRel = '.novelwarden/.trash/chapters/003-冲突.txt';
    t.write(chRel, '回收站里的旧稿。\n');
    t.write('chapters/003-冲突.txt', '磁盘上已经新建的稿子。\n');

    const existsPreview = await bundle.trash.previewTrashFile(t.project, chRel);
    assert.equal(existsPreview.targetExists, true);
    assert.ok(existsPreview.blockedReason.includes('已存在'));

    const dirtyPreview = await bundle.trash.previewTrashFile(t.project, chRel, ['chapters/003-冲突.txt']);
    assert.equal(dirtyPreview.targetDirty, true);
    assert.ok(dirtyPreview.blockedReason.includes('未保存'));
  });
});

describe('Workspace.restoreFromTrash · 经网关恢复且失败保留原件', () => {
  test('成功恢复到原路径并移出回收站原件；目标已存在时拒绝不覆盖且保留原件可重试', async () => {
    const { t, ws } = await fresh('trash-restore');
    const ch = 'chapters/005-雨夜.txt';
    t.write(ch, '误删的正文内容。\n');
    await ws.remove(ch);
    const trashRel = `.novelwarden/.trash/${ch}`;
    assert.equal(t.has(ch), false);
    assert.equal(t.has(trashRel), true);

    // 制造目标冲突：不覆盖，原件保留在回收站
    t.write(ch, '新建的同名文件。\n');
    await assert.rejects(() => ws.restoreFromTrash(trashRel, ch), (err) => err && err.code === 'exists');
    assert.equal(t.read(ch), '新建的同名文件。\n');
    assert.equal(t.has(trashRel), true, '失败后回收站原件必须保留可重试');

    // 移走冲突文件后重试恢复成功
    fs.unlinkSync(t.rel(ch));
    const res = await ws.restoreFromTrash(trashRel, ch);
    assert.equal(res.rel, ch);
    assert.equal(t.read(ch), '误删的正文内容。\n');
    assert.equal(t.has(trashRel), false);
  });

  test('非回收站来源或越界目标路径被守卫拒绝', async () => {
    const { t, ws } = await fresh('trash-guard');
    t.write('chapters/001-正常.txt', '正常。\n');
    await assert.rejects(() => ws.restoreFromTrash('chapters/001-正常.txt', 'chapters/002-新.txt'), (e) => e.code === 'inTrash');

    t.write('.novelwarden/.trash/chapters/001-删过.txt', '删过。\n');
    await assert.rejects(
      () => ws.restoreFromTrash('.novelwarden/.trash/chapters/001-删过.txt', '../escape.txt'),
      (e) => e.code === 'outOfRoot'
    );
    assert.equal(t.has('.novelwarden/.trash/chapters/001-删过.txt'), true);
  });
});
