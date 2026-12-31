import { addonMediaStyles, hasAddonCapability } from '../../core/addons';
import { iconSvg } from '../shared/icons';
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
 * 这里只剩**布局**——一套 VS Code 式工作台（2026-12-14 改版，设计见
 * docs/design/specs/2026-12-14-workbench-layout-design.md）：活动栏（顶上「≡」菜单）+ 左侧栏（只放列表）+
 * 编辑区与底部面板（日志）+ 右侧对话栏 + 页底状态栏；设置开成编辑区里的一个标签。没有标题栏，书名在状态栏左端。
 * 平板上左侧栏与对话栏是盖在编辑区上的抽屉（`#wbBackdrop` 是抽屉外面那层遮罩）；手机上多一条顶栏（`#wbPhoneHead`：「≡」、
 * 这一页的标题与动作，「资料」页下面多一行角色 / 设定 / 叙事线三段）与一页「更多」（`#wbMorePage`），活动栏成了底栏。
 * 这几块在宽屏上不显示（narrow.css）。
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
 * @param opts.systemOpen 服务那台机器上有没有能打开文件的系统程序，由调用方探测（`systemOpen.ts`）。没说当有。
 */
export function standalonePage(root?: string, version = '0.0.0', opts: { systemOpen?: boolean } = {}): string {
  // 有内置编辑器、但宿主取不到原生编辑器选区（「加入选区」由前端问内置编辑器要，没选中才弹粘贴框），
  // 也没有原生设置界面可跳；一个进程能同时开几个工程、每个窗口一个——这几个能力位就是这个壳与插件壳的全部界面差异。
  const caps = {
    builtinEditor: true,
    selectionFromEditor: false,
    nativeSettings: false,
    multiWindow: true,
    hostedAgents: hasAddonCapability('hostedAgents'),
    // 对话栏跟着编辑区当前那一章走：头上一行上下文代替「当前章」下拉，新对话放在对话栏头上（下面）。
    followEditor: true,
    systemOpen: opts.systemOpen !== false,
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

<!-- ---------------------------------------------------------- 手机顶栏（< 640px，view/phoneBar.ts）：「≡」+ 这一页的标题与动作。
     各页一组（data-page），露哪一组由 body 的 data-phone-page 定；正文页那一组由 editor.js 的标题栏填（#wbTopEditor）。 -->
<div class="wb-phonehead" id="wbPhoneHead">
  <header class="wb-topbar" id="wbTopBar">
    <button type="button" class="icon-btn wb-top-menu" id="wbTopMenuBtn" title="菜单" aria-label="菜单">${iconSvg('menu')}</button>
    <div class="wb-top-page" data-page="chapters">
      <span class="wb-top-title"><b class="wb-top-name">章节</b><small class="wb-top-sub" id="wbTopChaptersSub"></small></span>
      <button type="button" class="icon-btn" data-top-action="palette" title="找命令、转到一章" aria-label="找命令、转到一章">${iconSvg('search')}</button>
      <button type="button" class="icon-btn" data-top-action="newChapter" title="新建一章" aria-label="新建一章">${iconSvg('plus')}</button>
    </div>
    <div class="wb-top-page" data-page="library">
      <span class="wb-top-title"><b class="wb-top-name">资料</b><small class="wb-top-sub" data-top-book></small></span>
      <button type="button" class="icon-btn" data-top-action="palette" title="找命令、转到一张卡" aria-label="找命令、转到一张卡">${iconSvg('search')}</button>
      <button type="button" class="icon-btn" data-top-action="newLibrary" title="新建" aria-label="新建">${iconSvg('plus')}</button>
    </div>
    <div class="wb-top-page" data-page="prose" id="wbTopEditor"></div>
    <div class="wb-top-page" data-page="chat">
      <span class="wb-top-title"><b class="wb-top-name">对话</b><small class="wb-top-sub" data-top-book></small></span>
      <button type="button" class="icon-btn" data-top-action="sessions" title="对话历史" aria-label="对话历史">${iconSvg('history')}</button>
      <button type="button" class="icon-btn" data-top-action="newSession" title="开始新对话" aria-label="开始新对话">${iconSvg('plus')}</button>
    </div>
    <div class="wb-top-page" data-page="more">
      <span class="wb-top-title"><b class="wb-top-name">更多</b><small class="wb-top-sub" data-top-book></small></span>
    </div>
  </header>
  <div class="wb-top-seg" data-page="library" role="tablist" aria-label="资料">
    <button type="button" class="wb-seg-btn" data-library-tab="characters" role="tab">角色</button>
    <button type="button" class="wb-seg-btn" data-library-tab="lore" role="tab">设定</button>
    <button type="button" class="wb-seg-btn" data-library-tab="threads" role="tab">叙事线</button>
  </div>
</div>

<div class="wb-main">

  <!-- ---------------------------------------------------------- 活动栏 -->
  <!-- 顶上「≡」是原来标题栏的「文件 / 编辑 / 视图 / 帮助」（view/menubar.ts，id 沿用 wbMenubar）；导航项只切左侧栏的列表，设置沉底、
       点了在编辑区开成一个标签。手机上它是底栏（narrow.css）：章节 · 资料 · 正文 · 对话 · 更多，后四颗只在那儿出现（view/mobileNav.ts）。 -->
${tabbar(
  [
    { tab: 'project', projectTab: 'chapters', label: '章节', icon: iconSvg('book'), dotId: 'projectStaleDot' },
    { tab: 'project', projectTab: 'characters', label: '角色', icon: iconSvg('user') },
    { tab: 'project', projectTab: 'lore', label: '设定', icon: iconSvg('lore') },
    { tab: 'project', projectTab: 'threads', label: '叙事线', icon: iconSvg('threads') },
    { tab: 'files', label: '文件', icon: iconSvg('folder') },
    { tab: 'versions', label: '版本', icon: iconSvg('history') },
    { tab: 'library', label: '资料', icon: iconSvg('user'), nav: true },
    { tab: 'editor', label: '正文', icon: iconSvg('doc'), nav: true },
    { tab: 'chat', label: '对话', icon: iconSvg('chat'), nav: true },
    { tab: 'more', label: '更多', icon: iconSvg('more'), nav: true },
    { tab: 'settings', label: '设置', icon: iconSvg('gear'), push: true },
  ],
  {
    lead:
      '  <div class="wb-menubar" id="wbMenubar">' +
      `<button type="button" class="wb-menu-btn wb-menu-launch" id="wbMenuBtn" data-menu="main" title="菜单" aria-label="菜单">${iconSvg('menu')}</button>` +
      '</div>',
  }
)}

  <!-- ---------------------------------------------------------- 左侧栏：只放列表 -->
  <div class="wb-side" id="wbSide">
${projectPane({ projectNav: true })}

<!-- 文件页：插件形态由 VS Code 自己的资源管理器承担，那边不装配这一块。 -->
${filesPane(caps)}

<!-- 版本页：编辑区当前那份文件的时间线（editor.js 画）。插件形态用 VS Code 自己的时间线，不装配。 -->
${versionsPane()}
  </div>

  <!-- 手机的「更多」那一页（view/phoneBar.ts 画：文件、版本、存档点 / 长任务、Git 同步、日志 / 设置、使用说明）。 -->
  <section class="wb-more-page" id="wbMorePage" aria-label="更多"></section>

  <div class="wb-resizer" id="wbResizer" title="拖动调整宽度，双击复位"></div>

  <!-- ---------------------------------------------------------- 编辑区 + 底部面板 -->
  <div class="wb-center" id="wbCenter">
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
            <li><strong>写新书</strong>：「新建一本书」起个书名，再在左边「章节」里新建第 1 章，中间就能写。</li>
            <li><strong>已经写好的书</strong>：「导入写好的书」挑一本 txt，按「第一章 雪夜」这样单独一行的章标题切成一章一份。</li>
            <li><strong>让它帮你整理</strong>：到「设置」配一个模型。导入的书在左边「章节」最上面的「全书」上点右键，选「从已写正文补齐…」；之后每写完一章点一下「同步」，细纲、角色卡、设定、剧情线就跟到这一章。</li>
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
        <p>在左边点章节、角色卡或设定条目即可在这里编辑；模型采纳写入后也会自动打开。</p>
        <dl>
          <dt><kbd>Ctrl</kbd>+<kbd>S</kbd></dt><dd>保存当前文件</dd>
          <dt><kbd>Enter</kbd></dt><dd>在对话栏发送消息</dd>
          <dt><kbd>@</kbd></dt><dd>引用章节 / 角色 / 设定</dd>
        </dl>
      </div>
      <textarea class="ed-area hidden" id="edArea" spellcheck="false" wrap="soft"></textarea>
      <div class="ed-preview hidden" id="edPreview"></div>
    </div>
    <!-- 这一块的状态栏那一格不在这里：挪到了页底的状态栏（#wbStatusEditor），id 不变。 -->
  </section>

  <div class="wb-resizer wb-draft-resizer hidden" id="wbDraftResizer" title="拖动调整草稿栏宽度，双击复位"></div>
  </div>

  <!-- 设置在编辑区里开成一个标签（editor/settingsTab.ts 把它挂进那一块的 .ed-stage），没开之前收在这里。 -->
  <div class="wb-tab-host" id="wbTabHost" hidden>
${settingsPane(caps)}
  </div>

  <!-- 底部面板：日志。状态栏「日志」与 Ctrl+J 开关（view/layout.ts）。 -->
  <section class="wb-panel hidden" id="wbPanel" aria-label="底部面板">
    <div class="wb-panel-head">
      <span class="wb-panel-tab active">日志</span>
      <span class="spacer"></span>
      <button type="button" class="icon-btn" id="wbPanelClose" title="收起底部面板" aria-label="收起底部面板">${iconSvg('x')}</button>
    </div>
${logsPane()}
  </section>
  </div>

  <div class="wb-resizer wb-chat-resizer" id="wbChatResizer" title="拖动调整对话栏宽度，双击复位"></div>

  <!-- ---------------------------------------------------------- 右侧栏：对话 | Agent -->
  <aside class="wb-chat" id="wbChat" aria-label="对话栏">
    <div class="wb-chat-head" id="wbChatHead">
${
  caps.hostedAgents
    ? `      <span class="wb-seg" role="tablist" aria-label="对话栏">
        <button type="button" class="wb-seg-btn active" data-chat-seg="chat" role="tab" aria-selected="true">对话</button>
        <button type="button" class="wb-seg-btn" data-chat-seg="agent" role="tab" aria-selected="false">Agent</button>
      </span>`
    : '      <span class="wb-chat-title">对话</span>'
}
      <span class="spacer"></span>
      <button type="button" class="wb-session-btn" id="wbSessionBtn" title="切换对话（对话历史）" aria-haspopup="true" aria-expanded="false"><span class="wb-session-title" id="wbSessionTitle">对话历史</span><span class="wb-caret">${iconSvg('down')}</span></button>
      <button type="button" class="icon-btn" id="newSessionBtn" title="开始新对话" aria-label="开始新对话">${iconSvg('plus')}</button>
      <button type="button" class="icon-btn" id="wbChatHide" title="收起对话栏" aria-label="收起对话栏">${iconSvg('x')}</button>
    </div>
    <!-- 会话下拉（原「历史」页）：点右上角的会话名展开。 -->
    <div class="wb-session-drop hidden" id="wbSessionDrop">
${historyPane()}
    </div>

${chatPane(caps)}

${caps.hostedAgents ? `${agentPane(caps)}\n` : ''}  </aside>

  <!-- 平板上抽屉外面那层半透明遮罩：点一下收起抽屉（view/layout.ts）。 -->
  <div class="wb-backdrop" id="wbBackdrop" hidden></div>
</div>

<!-- ------------------------------------------------------------ 状态栏 -->
<footer class="wb-status" id="wbStatus">
  <button type="button" class="wb-status-item wb-book" id="wbTitle" data-version="${escapeHtml(version)}" title="换一本书">
    <span class="wb-logo">${LOGO_SVG}</span><span class="wb-title-text" id="wbTitleText">Novelwarden</span><span class="wb-caret">${iconSvg('down')}</span>
  </button>
  <button type="button" class="wb-status-item wb-env-status" id="wbEnvStatus" title="查看当前工程、连接与保存状态" aria-haspopup="dialog">
    <span class="wb-env-dot" aria-hidden="true"></span><span class="wb-env-label" id="wbEnvStatusText">未知</span>
  </button>
  <button type="button" class="wb-git-sync hidden" id="wbGitSync" title="Git 自动同步"></button>
${taskBar()}
  <span class="spacer"></span>
  <!-- 编辑区当前那一块的字数、今日码字、体检、行列、保存状态（editor.js 写；草稿区那一格也挂进来，只露当前那一块的）。 -->
  <div class="wb-status-editor" id="wbStatusEditor">
    <div class="ed-status" data-pane="main">
      <span class="ed-status-file" id="edStatusFile"></span>
      <span id="edStatusWords"></span>
      <span class="spacer"></span>
      <span id="edStatusPos"></span>
      <span class="ed-save-state" id="edStatusSave"></span>
    </div>
  </div>
  <button type="button" class="wb-status-item" id="wbLogsBtn" title="日志">${iconSvg('log')}日志<span class="tab-dot err hidden" id="logsErrorDot"></span></button>
  <button type="button" class="wb-status-item" id="wbChatBtn" title="显示 / 收起对话栏" aria-label="显示 / 收起对话栏">${iconSvg('chat')}</button>
  <button type="button" class="icon-btn wb-status-item" id="wbThemeBtn" title="切换主题" aria-label="切换主题">${iconSvg('sun')}</button>
</footer>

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
