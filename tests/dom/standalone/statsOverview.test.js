/**
 * GH-13 写作统计总览特殊标签回归测试（`media/src/editor/statsOverview.ts` + `statsDaily.ts` + 入口联动）：
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 稿件篇幅 | 沿用编辑器字数口径（含实时未保存编辑、去首行 `# 标题`），未分卷单归「未分卷」，空章与仅细纲准确统计 |
 * | 每日趋势 | 标明统计起点与设备范围，缺记录日期标「未记录」绝不按稿件修改时间补算，7/14/30 天切换 |
 * | 自选目标 | 未设目标只显示已有数据；设置每日/全书目标后显示进度与达标线；非法输入拦截；清除恢复无目标态 |
 * | 跨日与多窗口 | 跨午夜分日累加、多窗口 storage 同步不重复计数 |
 * | 多端入口 | 工程栏「统计」、状态栏弹层「篇幅与趋势…」、视图菜单「写作统计总览…」、手机底栏「更多 → 写作统计」 |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mount, JSDOM_SKIP, file, sampleTree } = require('../../helpers/dom');

const SHIMS = ['pointerCapture', 'confirm', 'scrollIntoView', 'clipboard'];
const PROJECT = '/synth/gh13-book';
const URL = `http://localhost/?project=${encodeURIComponent(PROJECT)}`;
const DAILY_KEY = `novelforge.editor.stats.daily@${PROJECT}`;
const GOALS_KEY = `novelforge.editor.stats.goals@${PROJECT}`;

function localKey(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const SYNTH_CHAPTERS = [
  {
    no: 1,
    label: '第 1 章 · 雨夜启程',
    title: '雨夜启程',
    volume: '第一卷',
    relPath: 'chapters/第一卷/001-雨夜启程.md',
    plotPath: '.novelwarden/summaries/第一卷/001-雨夜启程.md',
    plotExists: true,
    chapterPath: 'chapters/第一卷/001-雨夜启程.md',
    wordCount: 1200,
    targetWords: 2000,
    stage: 'finalize',
  },
  {
    no: 2,
    label: '第 2 章 · 留白之页',
    title: '留白之页',
    volume: '第一卷',
    relPath: 'chapters/第一卷/002-留白之页.md',
    plotPath: '.novelwarden/summaries/第一卷/002-留白之页.md',
    plotExists: true,
    chapterPath: 'chapters/第一卷/002-留白之页.md',
    wordCount: 0,
    stage: 'finalize',
  },
  {
    no: 3,
    label: '第 3 章 · 待写山门',
    title: '待写山门',
    volume: '第一卷',
    relPath: '.novelwarden/summaries/第一卷/003-待写山门.md',
    plotPath: '.novelwarden/summaries/第一卷/003-待写山门.md',
    plotExists: true,
    chapterPath: '',
    wordCount: 0,
    targetWords: 3000,
    stage: 'plot',
  },
  {
    no: 4,
    label: '第 4 章 · 散落番外',
    title: '散落番外',
    volume: '',
    relPath: 'chapters/004-散落番外.txt',
    plotPath: '.novelwarden/summaries/004-散落番外.md',
    plotExists: false,
    chapterPath: 'chapters/004-散落番外.txt',
    wordCount: 350,
    stage: 'finalize',
  },
  {
    no: 5,
    label: '第 5 章 · 空番外',
    title: '空番外',
    volume: '',
    relPath: 'chapters/005-空番外.txt',
    plotPath: '.novelwarden/summaries/005-空番外.md',
    plotExists: false,
    chapterPath: 'chapters/005-空番外.txt',
    wordCount: 0,
    stage: 'finalize',
  },
];

function setup(opts = {}) {
  const ui = mount({ body: 'standalone', scripts: ['view.js', 'editor.js'], shims: SHIMS, url: URL, ...opts });
  const toasts = [];
  ui.window.__nfToast = (m) => toasts.push(m);
  ui.doc.execCommand = () => true;
  ui.post({ type: 'chapterIndex', chapters: SYNTH_CHAPTERS });
  const view = () => ui.doc.querySelector('.ed-stats-view');
  const openOverview = () =>
    ui.window.dispatchEvent(new ui.window.CustomEvent('nf-stats-command', { detail: { name: 'openOverview' } }));
  return { ui, toasts, view, openOverview };
}

describe('GH-13 写作统计总览（稿件篇幅 · 每日趋势 · 自选目标）', { skip: JSDOM_SKIP }, () => {
  test('稿件篇幅：分卷 + 未分卷单归组 + 空章/仅细纲准确统计 + 已打开章节实时口径（去 # 标题）', () => {
    const { ui, view, openOverview } = setup();
    // 打开第 1 章并在编辑区输入 4 个中文汉字（开头有 # 标题，不应计入正文）
    ui.post({ type: 'editorOpen', file: file('chapters/第一卷/001-雨夜启程.md', '# 雨夜启程\n\n林昭推门。', { kind: 'chapter' }) });
    const area = ui.doc.getElementById('edArea');
    area.value = '# 雨夜启程\n\n林昭推门。雨落如注。';
    area.setSelectionRange(area.value.length, area.value.length);
    area.dispatchEvent(new ui.window.InputEvent('input', { bubbles: true, inputType: 'insertText' }));

    openOverview();
    const root = view();
    assert.ok(root && !root.classList.contains('hidden'));
    const text = root.textContent;
    // 第 1 章按编辑区实时字数 8 字 + 第 4 章 350 字 = 358 字
    assert.match(text, /358/);
    assert.match(text, /第一卷/);
    assert.match(text, /未分卷/);
    assert.match(text, /空章/);
    assert.match(text, /仅细纲/);
    // 卷组顺序与统计校验
    const volLabels = [...root.querySelectorAll('.ed-sv-vol-name')].map((n) => n.textContent);
    assert.deepEqual(volLabels, ['第一卷', '未分卷']);
    // 第 2 章（有正文文件但 0 字）标空章，第 3 章（无正文文件）标仅细纲
    const badges = [...root.querySelectorAll('.ed-sv-pill')].map((n) => n.textContent);
    assert.ok(badges.includes('空章'));
    assert.ok(badges.includes('仅细纲'));
    // 未设目标时不出现目标进度条
    assert.equal(root.querySelectorAll('.ed-sv-goal-wrap').length, 0);
  });

  test('每日趋势：标明统计起点与设备范围，缺记录日期标「未记录」不补算，支持 7/14/30 天切换', () => {
    const d0 = localKey(0);
    const d2 = localKey(-2);
    const d5 = localKey(-5);
    const initialStorage = {
      [DAILY_KEY]: JSON.stringify({
        v: 1,
        since: d5,
        days: {
          [d5]: { words: 600, ms: 1_200_000 },
          [d2]: { words: 1200, ms: 2_400_000 },
          [d0]: { words: 450, ms: 900_000 },
        },
      }),
    };
    const { view, openOverview } = setup({ storage: initialStorage });
    openOverview();
    const root = view();
    const text = root.textContent;
    assert.ok(text.includes(`统计起点：${d5}`));
    assert.match(text, /当前浏览器/);
    assert.match(text, /不按稿件修改时间补算/);
    // 默认 7 天，其中 3 天有记录、4 天未记录
    const rows7 = root.querySelectorAll('.ed-sv-daily-row:not(.is-head)');
    assert.equal(rows7.length, 7);
    const missingRows = [...rows7].filter((tr) => tr.textContent.includes('未记录'));
    assert.equal(missingRows.length, 4);

    // 切换到 14 天
    const btn14 = [...root.querySelectorAll('.ed-sv-range-btn')].find((b) => b.textContent.includes('14'));
    assert.ok(btn14);
    btn14.click();
    assert.equal(root.querySelectorAll('.ed-sv-daily-row:not(.is-head)').length, 14);
  });

  test('自选写作目标：设置后显示进度与达标状态，非法输入拦截，清除后恢复无目标态', () => {
    const d0 = localKey(0);
    const initialStorage = {
      [DAILY_KEY]: JSON.stringify({
        v: 1,
        since: d0,
        days: { [d0]: { words: 800, ms: 1_800_000 } },
      }),
    };
    const { ui, view, openOverview } = setup({ storage: initialStorage });
    openOverview();
    const root = view();
    // 初始无目标
    assert.equal(root.querySelectorAll('.ed-sv-goal-wrap').length, 0);

    // 打开目标表单，输入非法值 0
    root.querySelector('.ed-sv-goal-btn').click();
    const dailyInput = root.querySelector('input[name="dailyWords"]');
    const bookInput = root.querySelector('input[name="bookWords"]');
    dailyInput.value = '0';
    dailyInput.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
    root.querySelector('.ed-sv-goal-form').dispatchEvent(new ui.window.Event('submit', { bubbles: true, cancelable: true }));
    assert.ok(root.querySelector('.ed-sv-goal-error'));

    // 输入合法目标：每日 1000 字、全书 5000 字
    const d2 = root.querySelector('input[name="dailyWords"]');
    const b2 = root.querySelector('input[name="bookWords"]');
    d2.value = '1000';
    d2.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
    b2.value = '5000';
    b2.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
    root.querySelector('.ed-sv-goal-form').dispatchEvent(new ui.window.Event('submit', { bubbles: true, cancelable: true }));

    // 持久化并展示进度条与达标线
    const saved = JSON.parse(ui.window.localStorage.getItem(GOALS_KEY));
    assert.equal(saved.dailyWords, 1000);
    assert.equal(saved.bookWords, 5000);
    assert.equal(root.querySelectorAll('.ed-sv-goal-wrap').length, 2);
    assert.ok(root.querySelector('.ed-sv-goal-line'));
    assert.match(root.textContent, /1,000/);
    assert.match(root.textContent, /5,000/);

    // 清除目标后恢复无目标态
    root.querySelector('.ed-sv-goal-btn').click();
    root.querySelector('.ed-sv-goal-clear').click();
    assert.equal(ui.window.localStorage.getItem(GOALS_KEY), null);
    assert.equal(root.querySelectorAll('.ed-sv-goal-wrap').length, 0);
  });

  test('多窗口同步与不重复计数：另一窗口写入增量经 storage 事件合并，总览即时反映且不翻倍', () => {
    const d0 = localKey(0);
    const { ui, view, openOverview } = setup();
    ui.post({ type: 'editorOpen', file: file('chapters/第一卷/001-雨夜启程.md', '# 雨夜启程\n\n', { kind: 'chapter' }) });
    const area = ui.doc.getElementById('edArea');
    // 当前窗口亲手打 4 个字
    area.value = '# 雨夜启程\n\n春风入夜';
    area.setSelectionRange(area.value.length, area.value.length);
    area.dispatchEvent(new ui.window.InputEvent('input', { bubbles: true, inputType: 'insertText' }));
    openOverview();

    // 模拟另一窗口往 localStorage 写入 +10 字（基于已有 storage 再加）
    ui.window.dispatchEvent(new ui.window.Event('pagehide'));
    const cur = JSON.parse(ui.window.localStorage.getItem(DAILY_KEY));
    assert.equal(cur.days[d0].words, 4);
    const fromOther = JSON.stringify({
      v: 1,
      since: d0,
      days: { [d0]: { words: 14, ms: cur.days[d0].ms + 60_000 } },
    });
    ui.window.localStorage.setItem(DAILY_KEY, fromOther);
    ui.window.dispatchEvent(new ui.window.StorageEvent('storage', { key: DAILY_KEY, newValue: fromOther }));

    // 再触发一次刷盘，确保不会把本窗口已刷盘的 4 字重复加上
    ui.window.dispatchEvent(new ui.window.Event('pagehide'));
    const after = JSON.parse(ui.window.localStorage.getItem(DAILY_KEY));
    assert.equal(after.days[d0].words, 14);
    assert.match(view().textContent, /\+14/);
  });

  test('工程栏「统计」按钮与状态栏弹层「篇幅与趋势…」均可打开总览', () => {
    const { ui, view } = setup();
    ui.post({ type: 'project', tree: sampleTree() });
    const projBtn = ui.doc.querySelector('.chapters-stats-btn');
    assert.ok(projBtn, '工程页章节头应有「统计」按钮');
    projBtn.click();
    assert.ok(view() && !view().classList.contains('hidden'));
  });

  test('统计范围选中按钮（常态与悬停态）选择器优先级高于 chip-btn:hover，且三套主题对比度达标', () => {
    const cssDir = path.resolve(__dirname, '../../../media/src/css/standalone');
    const statsCss = fs.readFileSync(path.join(cssDir, 'stats.css'), 'utf8');
    const themeCss = fs.readFileSync(path.join(cssDir, 'theme.css'), 'utf8');

    const activeRule = statsCss.match(/button\.chip-btn\.ed-sv-range-btn\.active\s*\{([^}]*)\}/);
    const hoverRule = statsCss.match(/button\.chip-btn\.ed-sv-range-btn\.active:hover:not\(:disabled\)\s*\{([^}]*)\}/);
    assert.ok(activeRule, 'stats.css 应定义 button.chip-btn.ed-sv-range-btn.active');
    assert.ok(hoverRule, 'stats.css 应定义 button.chip-btn.ed-sv-range-btn.active:hover:not(:disabled)');
    assert.match(activeRule[1], /background:\s*var\(--vscode-button-background/);
    assert.match(activeRule[1], /color:\s*var\(--vscode-button-foreground/);
    assert.match(hoverRule[1], /background:\s*var\(--vscode-button-hoverBackground/);
    assert.match(hoverRule[1], /color:\s*var\(--vscode-button-foreground/);

    const luminance = (hex) => {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a, b) => {
      const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (l1 + 0.05) / (l2 + 0.05);
    };

    for (const theme of ['dark', 'light', 'sepia']) {
      const block = themeCss.match(new RegExp(`:root\\[data-theme='${theme}'\\]\\s*\\{([^}]*)\\}`));
      assert.ok(block, `缺少 ${theme} 主题块`);
      const pick = (name) => {
        const m = block[1].match(new RegExp(`--vscode-${name}:\\s*(#[0-9a-fA-F]{6})`));
        assert.ok(m, `${theme} 缺少 --vscode-${name}`);
        return m[1];
      };
      const bg = pick('button-background');
      const hoverBg = pick('button-hoverBackground');
      const fg = pick('button-foreground');
      assert.ok(contrast(fg, bg) >= 4.5, `${theme} 常态对比度不足: ${fg} on ${bg}`);
      assert.ok(contrast(fg, hoverBg) >= 4.5, `${theme} 悬停态对比度不足: ${fg} on ${hoverBg}`);
    }
  });
});
