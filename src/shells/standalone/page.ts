import { addonMediaStyles, hasAddonCapability } from '../../core/addons';
import {
  agentPane,
  chatPane,
  escapeHtml,
  filesPane,
  historyPane,
  logsPane,
  mergeModal,
  projectPane,
  providerModal,
  settingsPane,
  tabbar,
  taskBar,
  toastSlot,
  versionsPane,
} from '../shared/panes';

/**
 * 独立版的页面。
 *
 * pane 的 DOM 全部来自 [../shared/panes.ts](../shared/panes.ts)，与插件壳同一份；
 * 这里只剩**布局**——一套 VS Code 式工作台：标题栏（文件 / 编辑 / 视图 / 帮助）+ 活动栏 + 侧栏 + 内置编辑器。
 * 无工程时 body 带 `no-workspace`，编辑器区是 Get Started；工程名不写进首屏 HTML，
 * 由前端跟 `workspaces` 更新。
 * 布局本来就该按宿主分叉，内容不该。
 *
 * 这个模块刻意不牵进内嵌资源表（那在 [assets.ts](assets.ts)）：页面拼装是纯字符串
 * 活儿，不该因为要渲染一段 HTML 就依赖一个几十 MB 的生成文件。
 */

const LOGO_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 4.5A2.5 2.5 0 0 1 6.5 2H19v18H6.5A2.5 2.5 0 0 0 4 22z"/>' +
  '<path d="M8 6.5h7M8 10h7M8 13.5h4"/></svg>';

/**
 * @param version 「帮助 → 关于」里显示的版本号。由调用方传：它在编译时写进内嵌资源表
 *   （`assets.ts` 的 `PRODUCT_VERSION`），这个模块不牵那张表。从前这里运行时去读
 *   `package.json`，`bun build --compile` 出来的单文件旁边没有这个文件，装出来的版本永远是 0.0.0。
 */
export function standalonePage(root?: string, version = '0.0.0'): string {
  // 有内置编辑器、但宿主取不到原生编辑器选区（「加入选区」由前端问内置编辑器要，没选中才弹粘贴框），
  // 也没有原生设置界面可跳；一个进程能同时开几个工程、每个窗口一个——这几个能力位就是这个壳与插件壳的全部界面差异。
  const caps = {
    builtinEditor: true,
    selectionFromEditor: false,
    nativeSettings: false,
    multiWindow: true,
    hostedAgents: hasAddonCapability('hostedAgents'),
  };
  const extraStyles = addonMediaStyles()
    .map((name) => `<link href="/media/${name}" rel="stylesheet">`)
    .join('\n');
  const bodyClass = root ? 'workbench' : 'workbench no-workspace';
  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="dark">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, interactive-widget=resizes-content">
<meta name="theme-color" content="#181818">
<link href="/media/view.css" rel="stylesheet">
${extraStyles ? `${extraStyles}\n` : ''}<link href="/media/standalone.css" rel="stylesheet">
<link rel="icon" href="/favicon.ico" type="image/svg+xml">
<title>Novelwarden</title>
</head>
<body class="${bodyClass}">

<!-- ------------------------------------------------------------ 标题栏 -->
<header class="wb-title" id="wbTitle" data-version="${escapeHtml(version)}">
  <span class="wb-logo">${LOGO_SVG}</span>
  <nav class="wb-menubar" id="wbMenubar">
    <button type="button" class="wb-menu-btn" data-menu="file">文件</button>
    <button type="button" class="wb-menu-btn" data-menu="edit">编辑</button>
    <button type="button" class="wb-menu-btn" data-menu="view">视图</button>
    <button type="button" class="wb-menu-btn" data-menu="help">帮助</button>
  </nav>
  <span class="wb-title-text" id="wbTitleText">Novelwarden</span>
  <span class="spacer"></span>
  <button type="button" class="wb-git-sync hidden" id="wbGitSync" title="Git 自动同步"></button>
  <button class="icon-btn" id="wbThemeBtn" title="切换主题">☀</button>
  <!-- 窄屏上菜单栏收进这一颗（view/menubar.ts）；宽屏不显示。 -->
  <button type="button" class="icon-btn" id="wbMoreBtn" title="菜单" aria-label="菜单">⋯</button>
</header>

<div class="wb-main">

  <!-- ---------------------------------------------------------- 活动栏 -->
  <!-- 窄屏上它是底栏（narrow.css）：「正文」「更多」只在那儿出现，文件 / 历史 / 日志 / 设置收进「更多」（view/mobileNav.ts）。 -->
${tabbar([
  { tab: 'chat', label: '对话', icon: '✎' },
  ...(caps.hostedAgents ? [{ tab: 'agent', label: 'Agent', icon: '✦' }] : []),
  { tab: 'project', label: '工程', icon: '❐', dotId: 'projectStaleDot' },
  { tab: 'editor', label: '正文', icon: '¶', nav: true },
  { tab: 'files', label: '文件', icon: '🗀' },
  { tab: 'versions', label: '版本', icon: '±' },
  { tab: 'history', label: '历史', icon: '◷' },
  { tab: 'logs', label: '日志', icon: '☰', dotId: 'logsErrorDot', dotClass: 'err' },
  { tab: 'settings', label: '设置', icon: '⚙' },
  { tab: 'more', label: '更多', icon: '⋯', nav: true },
])}

  <!-- ---------------------------------------------------------- 侧栏 -->
  <div class="wb-side" id="wbSide">

${taskBar()}

${chatPane(caps)}

${caps.hostedAgents ? `${agentPane(caps)}\n` : ''}
${projectPane()}

<!-- 文件页：插件形态由 VS Code 自己的资源管理器承担，那边不装配这一块。 -->
${filesPane()}

<!-- 版本页：编辑区当前那份文件的时间线（editor.js 画）。插件形态用 VS Code 自己的时间线，不装配。 -->
${versionsPane()}

${historyPane()}

${logsPane()}

${settingsPane(caps)}
  </div>

  <div class="wb-resizer" id="wbResizer" title="拖动调整宽度，双击复位"></div>

  <!-- ---------------------------------------------------------- 编辑器 -->
  <!-- 两块编辑区并列：主区放正文，草稿区按需出现。草稿区的 DOM 由
       editor.js 克隆主区结构生成，这里只留容器与那条分隔条。 -->
  <div class="wb-editors" id="wbEditors">
  <section class="wb-editor" id="wbEditor">
    <div class="ed-tabs" id="edTabs"></div>

    <div class="ed-toolbar hidden" id="edToolbar">
      <span class="ed-path" id="edPath"></span>
      <button class="chip-btn" id="edPreviewBtn" title="预览 Markdown">预览</button>
      <button class="chip-btn hidden" id="edPlotBtn" title="打开这一章的细纲（并排；还没有就按模板建一份）">细纲</button>
      <button class="chip-btn hidden" id="edDraftBtn" title="打开这一章的草稿（并排）">草稿</button>
      <button class="chip-btn" id="edRevertBtn" title="放弃修改，重新从磁盘读取">还原</button>
      <button class="chip-btn ed-external-btn" id="edExternalBtn" title="用系统默认程序打开">外部打开</button>
      <button class="primary" id="edSaveBtn" title="保存（Ctrl+S）">保存</button>
    </div>

    <div class="ed-conflict hidden" id="edConflict">
      <span class="ed-conflict-text" id="edConflictText"></span>
      <button class="chip-btn" id="edConflictTake">用磁盘版本覆盖编辑器</button>
      <button class="chip-btn" id="edConflictForce">用编辑器内容强制保存</button>
    </div>

    <!-- 查找替换条不写在这里：两块编辑区的那一条都由 editor.js 的 find.ts 现造（DOM 只生成一份）。 -->
    <div class="ed-stage">
      <!-- 欢迎页（2026-10-24 新手上手）：开始的三条路、最近打开、一段怎么上手。不是强制的引导，看一眼就能开写；
           「帮助 → 欢迎页面」随时再打开。「新建一本书」「导入写好的书」各是一张表单，见 media/src/view/welcome.ts。 -->
      <div class="nf-welcome" id="nfWelcome">
        <div class="nf-welcome-col">
          <h2>开始</h2>
          <button type="button" class="nf-welcome-link" data-welcome="newProject">新建一本书…</button>
          <button type="button" class="nf-welcome-link" data-welcome="importBook">导入写好的书（txt）…</button>
          <button type="button" class="nf-welcome-link" data-welcome="openFolder">打开文件夹…</button>
        </div>
        <div class="nf-welcome-col">
          <h2>最近</h2>
          <ul class="nf-recent" id="nfRecentList"></ul>
        </div>
        <div class="nf-welcome-col nf-welcome-copy">
          <h2>怎么上手</h2>
          <p>写长篇小说的编辑器，边写边把整本书整理清楚。</p>
          <ol class="nf-welcome-steps">
            <li><strong>写新书</strong>：「新建一本书」起个书名，再在「工程 → 章节」里新建第 1 章，右边就能写。</li>
            <li><strong>已经写好的书</strong>：「导入写好的书」挑一本 txt，按「第一章 雪夜」这样单独一行的章标题切成一章一份。</li>
            <li><strong>让它帮你整理</strong>：到「设置」配一个模型。导入的书点对话页的主按钮「从已写正文补齐」；之后每写完一章点一下「同步」，细纲、角色卡、设定、剧情线就跟到这一章。</li>
            <li>光写字不需要模型。书就是文件夹里的普通文件，可以拿 Git 备份；已经在用的书用「打开文件夹」。</li>
          </ol>
          <dl>
            <dt><kbd>Ctrl</kbd>+<kbd>O</kbd></dt><dd>打开文件夹</dd>
            <dt><kbd>Ctrl</kbd>+<kbd>P</kbd></dt><dd>转到一章或一个文件</dd>
            <dt><kbd>Ctrl</kbd>+<kbd>/</kbd></dt><dd>快捷键一览</dd>
          </dl>
        </div>
      </div>
      <div class="ed-welcome" id="edWelcome">
        <span class="ed-welcome-logo">${LOGO_SVG}</span>
        <h2>还没有打开文件</h2>
        <p>在「工程」页点章节、角色卡或设定条目即可在这里编辑；模型采纳写入后也会自动打开。</p>
        <dl>
          <dt><kbd>Ctrl</kbd>+<kbd>S</kbd></dt><dd>保存当前文件</dd>
          <dt><kbd>Enter</kbd></dt><dd>在对话页发送消息</dd>
          <dt><kbd>@</kbd></dt><dd>引用章节 / 角色 / 设定</dd>
        </dl>
      </div>
      <textarea class="ed-area hidden" id="edArea" spellcheck="false" wrap="soft"></textarea>
      <div class="ed-preview hidden" id="edPreview"></div>
    </div>

    <div class="ed-status">
      <span id="edStatusFile"></span>
      <span id="edStatusWords"></span>
      <span class="spacer"></span>
      <span id="edStatusPos"></span>
      <span class="ed-save-state" id="edStatusSave"></span>
    </div>
  </section>

  <div class="wb-resizer wb-draft-resizer hidden" id="wbDraftResizer" title="拖动调整草稿栏宽度，双击复位"></div>
  </div>
</div>

${providerModal()}
${mergeModal()}

${toastSlot()}
<script src="/media/bridge.js"></script>
<script src="/media/view.js"></script>
<script src="/media/editor.js"></script>
<script src="/media/explorer.js"></script>
</body>
</html>`;
}
