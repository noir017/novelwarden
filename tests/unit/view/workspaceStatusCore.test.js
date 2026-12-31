/**
 * 工程、连接、保存、同步与候选稿范围纯逻辑单测（`media/src/view/workspaceStatusCore.ts`，零 DOM）。
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const {
  CANDIDATE_SCOPE_NOTE,
  buildWorkspaceStatus,
  chapterSyncFromIndex,
  classifyEndpoint,
  sanitizeOrigin,
} = loadModule('media/src/view/workspaceStatusCore.ts');

function baseInput(overrides = {}) {
  return {
    location: { protocol: 'http:', host: '127.0.0.1:3456', hostname: '127.0.0.1' },
    shellMode: null,
    workspacesReceived: true,
    hasWorkspace: true,
    projectName: '青云剑录',
    projectRoot: '/books/local/qingyun',
    connectionPhase: 'connected',
    save: {
      available: true,
      openCount: 1,
      dirtyCount: 0,
      savingCount: 0,
      savingSlowCount: 0,
      savingLostCount: 0,
      conflictCount: 0,
      goneCount: 0,
      autoSave: false,
      lastSavedAt: new Date(2026, 11, 31, 9, 5).getTime(),
    },
    chapterSync: {
      initialized: true,
      chapterCount: 10,
      summarizedCount: 8,
      staleCount: 2,
      plotCount: 12,
    },
    gitSyncReceived: true,
    gitSync: { enabled: true, phase: 'synced', label: '已同步' },
    candidateReceived: true,
    candidateIndex: {
      initialized: true,
      openCount: 0,
      items: [],
      ambiguous: [],
      damaged: [],
      countsByChapterPath: {},
      countsByPlotPath: {},
    },
    candidateError: null,
    ...overrides,
  };
}

function rowOf(view, key) {
  return view.rows.find((r) => r.key === key);
}

describe('workspaceStatusCore', () => {
  test('sanitizeOrigin 严格脱敏：剥离 token、查询串、路径、hash 与凭据，不暴露敏感信息', () => {
    assert.equal(
      sanitizeOrigin('https://user:secret@novel.example.com:8443/ws?token=tok_12345&project=/a/b#frag'),
      'https://novel.example.com:8443'
    );
    assert.equal(
      sanitizeOrigin({ protocol: 'http:', host: '127.0.0.1:4123' }),
      'http://127.0.0.1:4123'
    );
    assert.equal(sanitizeOrigin({ protocol: 'vscode-webview:', host: 'abc' }), null);
    assert.equal(sanitizeOrigin(null), null);
  });

  test('classifyEndpoint 区分本机、远程、Android 壳模式与未知', () => {
    assert.equal(classifyEndpoint({ protocol: 'http:', host: '127.0.0.1:3456' }).kind, 'local');
    assert.equal(classifyEndpoint({ protocol: 'http:', host: 'localhost:3456' }).kind, 'local');
    assert.equal(classifyEndpoint({ protocol: 'http:', host: '[::1]:3456' }).kind, 'local');
    assert.equal(classifyEndpoint({ protocol: 'https:', host: 'novel.example.com' }).kind, 'remote');
    assert.equal(classifyEndpoint(null).kind, 'unknown');

    // Android 远程模式即使经端口转发落在 127.0.0.1，也优先采信壳上报的 remote
    const androidRemote = classifyEndpoint({ protocol: 'http:', host: '127.0.0.1:8080' }, 'remote');
    assert.equal(androidRemote.kind, 'remote');
    assert.equal(androidRemote.label, '远程');
    assert.equal(androidRemote.origin, 'http://127.0.0.1:8080');

    const androidLocal = classifyEndpoint({ protocol: 'http:', host: '127.0.0.1:43210' }, 'local');
    assert.equal(androidLocal.kind, 'local');
    assert.equal(androidLocal.label, '本机');
  });

  test('同名不同工程通过完整根路径明确区分', () => {
    const a = buildWorkspaceStatus(baseInput({ projectName: '青云剑录', projectRoot: '/srv/a/青云剑录' }));
    const b = buildWorkspaceStatus(baseInput({ projectName: '青云剑录', projectRoot: '/srv/b/青云剑录' }));
    assert.equal(rowOf(a, 'project').value, '青云剑录');
    assert.equal(rowOf(b, 'project').value, '青云剑录');
    assert.equal(rowOf(a, 'project').secondary, '/srv/a/青云剑录');
    assert.equal(rowOf(b, 'project').secondary, '/srv/b/青云剑录');
    assert.notEqual(rowOf(a, 'project').secondary, rowOf(b, 'project').secondary);
  });

  test('未收到保存回执（保存中/超时/断线等待回执/未保存/冲突/磁盘消失）绝不显示已保存', () => {
    const cases = [
      { savingCount: 1, savingSlowCount: 0, savingLostCount: 0, dirtyCount: 1, expect: '等待回执' },
      { savingCount: 1, savingSlowCount: 1, savingLostCount: 0, dirtyCount: 1, expect: '超时' },
      { savingCount: 1, savingSlowCount: 0, savingLostCount: 1, dirtyCount: 1, expect: '已断线' },
      { savingCount: 0, savingSlowCount: 0, savingLostCount: 0, dirtyCount: 2, expect: '未保存' },
      { savingCount: 0, savingSlowCount: 0, savingLostCount: 0, dirtyCount: 0, conflictCount: 1, expect: '冲突' },
      { savingCount: 0, savingSlowCount: 0, savingLostCount: 0, dirtyCount: 0, goneCount: 1, expect: '不存在' },
    ];
    for (const c of cases) {
      const view = buildWorkspaceStatus(
        baseInput({
          save: {
            available: true,
            openCount: 2,
            dirtyCount: c.dirtyCount ?? 0,
            savingCount: c.savingCount ?? 0,
            savingSlowCount: c.savingSlowCount ?? 0,
            savingLostCount: c.savingLostCount ?? 0,
            conflictCount: c.conflictCount ?? 0,
            goneCount: c.goneCount ?? 0,
            autoSave: false,
            lastSavedAt: Date.now(),
          },
        })
      );
      const saveRow = rowOf(view, 'save');
      assert.ok(saveRow.value.includes(c.expect), `期望包含 ${c.expect}，实际：${saveRow.value}`);
      assert.ok(!saveRow.value.includes('已保存'), `未回执时绝不能显示已保存，实际：${saveRow.value}`);
    }

    // 全部回执完成且无脏改动时才显示已保存
    const saved = buildWorkspaceStatus(baseInput());
    assert.ok(rowOf(saved, 'save').value.includes('已保存'));
  });

  test('旧服务未提供 candidateIndex 时标「未知」，绝不误报成无候选稿', () => {
    const oldServer = buildWorkspaceStatus(
      baseInput({
        candidateReceived: false,
        candidateIndex: null,
      })
    );
    const cand = rowOf(oldServer, 'candidate');
    assert.ok(cand.value.includes('未知'), cand.value);
    assert.ok(!cand.value.includes('0 份'), cand.value);
    assert.ok(!cand.value.includes('无待审'), cand.value);
    assert.equal(cand.note, CANDIDATE_SCOPE_NOTE);

    // 明确收到 0 份索引才标 0 份
    const zero = buildWorkspaceStatus(baseInput({ candidateReceived: true }));
    assert.ok(rowOf(zero, 'candidate').value.includes('0 份'));

    // 有待审与待核对时展示清晰计数
    const hasPending = buildWorkspaceStatus(
      baseInput({
        candidateReceived: true,
        candidateIndex: {
          initialized: true,
          openCount: 3,
          items: [],
          ambiguous: [{}],
          damaged: [{}],
          countsByChapterPath: {},
          countsByPlotPath: {},
        },
      })
    );
    assert.equal(rowOf(hasPending, 'candidate').value, '3 份待审（含 1 份待核对，1 份损坏）');
  });

  test('仅拉取 Git 时仍清楚说明 Git 不同步候选稿，候选稿只留在当前服务目录', () => {
    const view = buildWorkspaceStatus(
      baseInput({
        gitSyncReceived: true,
        gitSync: { enabled: true, phase: 'synced', label: '已同步' },
      })
    );
    assert.ok(rowOf(view, 'gitSync').note.includes('不会同步候选稿'));
    assert.ok(rowOf(view, 'candidate').note.includes('.novelwarden/candidates/'));
    assert.ok(rowOf(view, 'candidate').note.includes('Git 拉取也不会同步候选稿'));
  });

  test('无法确认的维度一律显式标「未知」', () => {
    const unknown = buildWorkspaceStatus({
      location: null,
      shellMode: null,
      workspacesReceived: false,
      hasWorkspace: false,
      projectName: null,
      projectRoot: null,
      connectionPhase: 'unknown',
      save: null,
      chapterSync: null,
      gitSyncReceived: false,
      gitSync: null,
      candidateReceived: false,
      candidateIndex: null,
      candidateError: null,
    });
    assert.equal(rowOf(unknown, 'endpoint').value, '未知');
    assert.equal(rowOf(unknown, 'project').value, '未知');
    assert.equal(rowOf(unknown, 'connection').value, '未知');
    assert.equal(unknown.pill.text, '未知');

    // 打开工程但尚未收到索引与保存信息
    const openUnknown = buildWorkspaceStatus({
      location: null,
      shellMode: null,
      workspacesReceived: true,
      hasWorkspace: true,
      projectName: '青云剑录',
      projectRoot: null,
      connectionPhase: 'unknown',
      save: { available: false, openCount: 0, dirtyCount: 0, savingCount: 0, savingSlowCount: 0, savingLostCount: 0, conflictCount: 0, goneCount: 0, autoSave: false },
      chapterSync: null,
      gitSyncReceived: false,
      gitSync: null,
      candidateReceived: false,
      candidateIndex: null,
      candidateError: null,
    });
    assert.equal(rowOf(openUnknown, 'save').value, '未知');
    assert.equal(rowOf(openUnknown, 'chapterSync').value, '未知');
    assert.equal(rowOf(openUnknown, 'gitSync').value, '未知');
    assert.ok(rowOf(openUnknown, 'candidate').value.includes('未知'));
  });

  test('chapterSyncFromIndex 统计已同步与待同步章数', () => {
    const sync = chapterSyncFromIndex([
      { stage: 'synced' },
      { stage: 'unsynced' },
      { stage: 'empty' },
    ]);
    assert.deepEqual(sync, {
      initialized: true,
      chapterCount: 2,
      summarizedCount: 1,
      staleCount: 1,
      plotCount: 3,
    });
  });
});
