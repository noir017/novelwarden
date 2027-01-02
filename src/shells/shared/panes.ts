/**
 * 页面骨架：**所有 pane 的 DOM 只在这里定义一次**。
 *
 * 从前插件壳的 webviewHtml.ts 与独立版的 html.ts 各存了一份，约 200 行逐字
 * 重复，AGENTS.md 里还专门立过一条「加按钮要同时改两处」的规矩——那是给重复
 * 打的补丁。现在两个壳都从这里取，各自只保留布局外壳与 head/CSP/资源 URL。
 *
 * 三条约束（见 ../README.md 的壳契约）：
 * - **零宿主 import**（只 import 同目录同样零依赖的 `icons.ts`）：不碰 `vscode`、不碰 `node:`、不碰 `bun:`。任何壳都要能用它，
 *   包括将来跑在别的运行时里的壳。由 tests/contract/shellPurity.test.js 守着。
 * - **差异用选项表达，不判断「我是哪个壳」**：宿主有没有某个能力，就传不传那个选项。
 * - **只有一个壳用到的 pane 也放这里**（`filesPane`），这样第四个壳想装配它时
 *   不必去另一个壳里抄。
 *
 * 缩进在这里是统一的一套，与两个壳原来各自的缩进无关——jsdom 只认结构与 id。
 */
import { iconSvg } from './icons';

export interface PaneOptions {
  /**
   * 宿主自带内置编辑器（独立版的工作台右半边）。
   * 影响的只是空状态里多给一句「右侧是内置编辑器」的指路。
   */
  builtinEditor?: boolean;
  /**
   * 宿主能取到**原生编辑器的选区**（插件壳）。取不到的宿主（独立版）由前端问内置编辑器要选区，
   * 没选中时弹粘贴框，title 因此多说一句。
   */
  selectionFromEditor?: boolean;
  /**
   * 宿主有原生设置界面可跳（只有 VS Code 有）。
   * 没有这个能力时按钮**根本不渲染**——不是渲染出来再让前端 hidden 掉。
   */
  nativeSettings?: boolean;
  /**
   * 宿主能同时开几个工程、每个窗口一个（独立版）。设置页因此多一页「通用」，
   * 放「新窗口中打开项目」。插件一个窗口就是一个 VS Code 工作区，没有这一项。
   */
  multiWindow?: boolean;
  /**
   * 宿主支持托管外部 ACP agent（独立版与 VS Code 均支持）。
   * 有这个能力才渲染「Agent」页签与 `pane-agent`；没有时不渲染。
   */
  hostedAgents?: boolean;
  /**
   * 宿主把工程页的子页签（章节 / 角色 / 设定 / 叙事线）摆成自己的导航项（独立版工作台的活动栏）：
   * 工程页不画自己的页签条，只留一条标题栏；「概览」那几行由前端并进各页顶上。
   */
  projectNav?: boolean;
  /**
   * 宿主的对话栏跟着编辑区当前那一章走（独立版工作台 2026-12-14 P2）：对话页头上一行上下文（跟随编辑器 / 固定某一章 / 全书，
   * `media/src/view/chatContext.ts`）代替输入框旁的「当前章」下拉（`#targetSelect` 不渲染）；「新对话」由外壳放在对话栏头上
   * （`#newSessionBtn` 不在这里）；输入区排成一行，@ 与选区是图标；空状态按这一套说。插件形态不带，照旧。
   */
  followEditor?: boolean;
  /**
   * 宿主能把文件交给系统默认程序打开（独立版：服务那台机器上有这样的程序，容器里没有）。
   * 没有时前端不给「在系统中打开」「外部打开」。
   */
  systemOpen?: boolean;
}

/** 活动栏/标签栏的一项。 */
export interface TabItem {
  /** `data-tab` 的值，前端按它切页。 */
  tab: string;
  label: string;
  /** 活动栏形态的图标字符；插件的横向标签栏不带图标。 */
  icon?: string;
  /** 右上角小圆点的 id（如 `projectStaleDot`）。 */
  dotId?: string;
  /** 圆点的额外 class（如 `err`）。 */
  dotClass?: string;
  /**
   * 不是一页，是窄屏底栏上的一颗导航键（独立版的「正文」「更多」）：写成 `data-nav` 而不是 `data-tab`，
   * 页签切换不认它，由 `media/src/view/mobileNav.ts` 接手。
   */
  nav?: boolean;
  /** 落到工程页的哪个子页签（`data-project-tab`）：活动栏上的「章节」「角色」……都是工程页，各开一个子页签。 */
  projectTab?: string;
  /** 从这一项起往后排到底（活动栏上的「设置」沉底）。 */
  push?: boolean;
  /** 鼠标停上去的说明。 */
  title?: string;
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

/**
 * 标签栏 / 活动栏。第一项默认选中。
 *
 * 两个壳的观感差别（横向文字标签 vs 纵向图标）全在 CSS 里，这里只管
 * `data-tab` 与圆点——前端认的就是这些。
 *
 * `lead` 是排在第一项前面的一段 HTML（独立版活动栏顶上的「≡」菜单按钮），不算页签。
 */
export function tabbar(items: TabItem[], opts: { lead?: string } = {}): string {
  const buttons = items
    .map((item, i) => {
      const icon = item.icon ? `<span class="tab-icon">${item.icon}</span>` : '';
      const label = item.icon ? `<span>${item.label}</span>` : item.label;
      const dot = item.dotId
        ? `<span class="tab-dot${item.dotClass ? ` ${item.dotClass}` : ''} hidden" id="${item.dotId}"></span>`
        : '';
      const key = item.nav ? 'data-nav' : 'data-tab';
      const sub = item.projectTab ? ` data-project-tab="${item.projectTab}"` : '';
      const title = item.title ? ` title="${escapeHtml(item.title)}"` : '';
      const cls = `tab${i === 0 && !item.nav ? ' active' : ''}${item.push ? ' tab-push' : ''}`;
      return `  <button class="${cls}" ${key}="${item.tab}"${sub}${title}>${icon}${label}${dot}</button>`;
    })
    .join('\n');
  return `<nav class="tabbar" id="tabbar">\n${opts.lead ? `${opts.lead}\n` : ''}${buttons}\n</nav>`;
}

/** 对话页：页头（上下文 / 当前产物入口）+ 消息流 + 写作动作条 + 输入区。 */
export function chatPane(opts: PaneOptions = {}): string {
  const follow = !!opts.followEditor;
  const editorHint = opts.builtinEditor && !follow
    ? '\n      <p>在「工程」页点任意文件即可在内置编辑器里打开编辑<span class="kbd-hint">，<kbd>Ctrl</kbd>+<kbd>S</kbd> 保存</span>。</p>'
    : '';
  const selTitle = opts.selectionFromEditor
    ? '把编辑器中选中的文字加入上下文'
    : '把编辑器中选中的文字加入上下文（没有选中时粘贴一段原文）';
  // 对话页头：插件是「当前产物 · 自由讨论 ○ ＋」那一行；独立版是一行上下文（讨论的是哪一章，点开换），新对话挪到对话栏头上。
  const head = follow
    ? `  <div class="chat-head chat-ctx" id="chatHead">
    <button type="button" class="chat-ctx-btn" id="chatCtxBtn" title="对话讨论的是哪一章：跟随编辑器、固定在某一章，或全书讨论" aria-haspopup="true">
      ${iconSvg('pin', 'chat-ctx-icon')}<span class="chat-crumb" id="chatCrumb">全书</span><span class="chat-ctx-mode" id="chatCtxMode">跟随编辑器</span><span class="spacer"></span><span class="wb-caret">${iconSvg('down')}</span>
    </button>
    <button class="wb-entry hidden" id="workbench"></button>
    <button class="pipeline-new hidden" id="renamePlotBtn" title="重命名当前章节" aria-label="重命名当前章节">✎</button>
  </div>`
    : `  <div class="chat-head" id="chatHead">
    <div class="chat-head-top">
      <div class="chat-crumb" id="chatCrumb">全书 · 自由讨论</div>
      <button class="wb-entry hidden" id="workbench"></button>
      <button class="pipeline-new hidden" id="renamePlotBtn" title="重命名当前章节" aria-label="重命名当前章节">✎</button>
      <button class="pipeline-new" id="newSessionBtn" title="开始新对话" aria-label="开始新对话">＋</button>
    </div>
  </div>`;
  const emptyHint = follow
    ? `      <p><strong>跟着编辑区里的这一章讨论，或者写正文</strong></p>
      <p>对话讨论的是上面那一行说的那一章：缺省跟随编辑器，点开可以固定在某一章，或改成全书讨论。写这一章、接着写、重写、同步在编辑区标题栏的主按钮上；生成在这里流式输出，写进正文之前先问你。直接打字发送是自由讨论，不改工程文件。</p>
      <p>用 <kbd>@</kbd> 引用正文、角色卡或任意文件；在左侧栏点章节、角色或设定，在编辑区打开<span class="kbd-hint">，<kbd>Ctrl</kbd>+<kbd>S</kbd> 保存</span>。</p>`
    : `      <p><strong>选定一章开始写正文，或直接打字自由讨论</strong></p>
      <p>在下方下拉框选定任意一章（或在「工程」页右键进入），输入框上方会出现「写第 N 章」或「接着写 / 重写（隔离旧稿）」动作按钮；直接打字发送则是自由讨论，不会修改工程文件。</p>
      <p>用 <kbd>@</kbd> 引用正文、角色卡或任意文件；长篇整理（同步细纲、角色卡、设定、叙事线与时间线）在「工程」页操作。</p>${editorHint}`;
  // 输入区那一排：独立版 @ 与选区是图标、没有「当前章」下拉（上下文行管它）。
  const tools = follow
    ? `      <button class="composer-tool key-only" id="atBtn" title="引用文件或正文（在输入框里打 @ 也一样）" aria-label="引用文件或正文">${iconSvg('at')}</button>
      <button class="composer-tool key-only" id="selBtn" title="${selTitle}" aria-label="加入选区">${iconSvg('sel')}</button>
      <select id="modelSelect" title="使用哪个模型"></select>
      <!-- 思考深度：跟着**会话**走，不是设置项（见 core/model/session.ts）。 -->
      <select id="thinkSelect" title="让模型想多深"></select>`
    : `      <button class="composer-tool key-only" id="atBtn" title="引用文件或正文（在输入框里打 @ 也一样）" aria-label="引用文件或正文"><span class="tool-key">@</span></button>
      <button class="composer-tool" id="selBtn" title="${selTitle}">加入选区</button>
      <select id="modelSelect" title="使用哪个模型"></select>
      <!-- 思考深度：跟着**会话**走，不是设置项（见 core/model/session.ts）。 -->
      <select id="thinkSelect" title="让模型想多深"></select>
      <select id="targetSelect" title="当前创作目标"></select>`;
  return `<section class="pane active" id="pane-chat">
${head}

  <div class="messages" id="messages">
    <div class="empty" id="emptyHint">
${emptyHint}
    </div>
    <!-- 打开的文件夹还不是小说工程：消息区只放这一块（W12）。由 #messages 上的 uninit 类切换。 -->
    <div class="empty" id="initHint">
      <p><strong>下一步：把这个文件夹初始化成小说工程</strong></p>
      <p>会创建 chapters/ 与 .novelwarden/ 目录及模板文件。</p>
      <p><button class="primary" id="initProjectBtn">初始化小说工程</button></p>
    </div>
  </div>

  <!-- 选定某一章时的极简写作动作条：无正文显示「写第 N 章」，已有正文显示「接着写」「重写（隔离旧稿）」。 -->
  <div class="write-actions hidden" id="writeActions"></div>

  <div class="composer" id="composer">
    <!-- 动手之前那一句问。**固定在输入框上方**，不跟着消息流滚：循环正卡在这里
         等回答，一张会滚出视野的卡片等于没人看见（Cursor 那一套）。答完卡片就
         走，只在消息流里留一行「已跳过/已允许」当记录。 -->
    <div class="gate-dock hidden" id="gateDock"></div>
    <div class="chips" id="chips"></div>
    <div class="composer-input" id="composerInput">
      <textarea id="input" rows="3" placeholder="输入问题自由讨论，或先写好要求再点上方写作按钮…（Enter 发送，Shift+Enter 换行）"></textarea>
    </div>
    <div class="composer-bar">
${tools}
      <span class="spacer"></span>
      <button class="primary" id="sendBtn">发送</button>
      <button class="danger hidden" id="stopBtn">停止</button>
    </div>
    <div class="composer-meta" id="providerMeta"></div>
  </div>
</section>`;
}

/**
 * Agent 页：专门承载托管外部 ACP agent 会话（与对话页隔离）。
 *
 * 头部（会话切换、新建、名称/运行态/用量/关闭进程）+ 消息流 + 输入区（权限/表单卡片、
 * 附件、斜杠命令、动态选项、发送/停止）。没有对话页头当前产物入口、写作动作条与普通对话的三个下拉框。
 */
export function agentPane(opts: PaneOptions = {}): string {
  const selTitle = opts.selectionFromEditor
    ? '把编辑器中选中的文字加入上下文'
    : '把编辑器中选中的文字加入上下文（没有选中时粘贴一段原文）';
  return `<section class="pane" id="pane-agent">
  <div class="agent-head" id="agentHead">
    <div class="agent-head-top">
      <select class="agent-session-select" id="agentSessionSelect" title="切换托管 Agent 会话" aria-label="切换托管 Agent 会话"></select>
      <button class="pipeline-new hidden" id="agentSessionMenuBtn" title="当前会话操作" aria-label="当前会话操作">⋯</button>
      <button class="pipeline-new" id="newAgentSessionBtn" title="新建托管 Agent 会话" aria-label="新建托管 Agent 会话">＋</button>
    </div>
    <div class="agent-bar hidden" id="agentBar"></div>
  </div>

  <div class="messages" id="agentMessages"></div>

  <div class="composer" id="agentComposer">
    <div class="gate-dock hidden" id="agentGateDock"></div>
    <div class="chips" id="agentChips"></div>
    <div class="composer-input" id="agentComposerInput">
      <textarea id="agentInput" rows="3" placeholder="向托管 Agent 发消息…（Enter 发送，Shift+Enter 换行，打 / 看命令，@ 引用文件）"></textarea>
    </div>
    <div class="composer-bar">
      <button class="composer-tool key-only" id="agentAtBtn" title="引用文件或正文（在输入框里打 @ 也一样）" aria-label="引用文件或正文"><span class="tool-key">@</span></button>
      <button class="composer-tool" id="agentSelBtn" title="${selTitle}">加入选区</button>
      <button class="composer-tool key-only" id="agentCmdBtn" title="Agent 命令（在输入框里直接打 / 也一样）" aria-label="Agent 命令"><span class="tool-key">/</span></button>
      <div class="agent-options hidden" id="agentOptions"></div>
      <span class="spacer"></span>
      <button class="primary" id="agentSendBtn">发送</button>
      <button class="danger hidden" id="agentStopBtn">停止</button>
    </div>
    <div class="composer-meta" id="agentMeta"></div>
  </div>
</section>`;
}

/**
 * 页头的长任务条（W8、D24）：正在跑的长任务（定稿、同步细纲、从已写正文补齐……）。**所有页签都看得见**
 * ——从前它长在工程页里，从对话页点的定稿、批量跑起来之后切回对话页就什么都看不见了。
 * 没有任务时整块隐藏。两个壳各自把它放在页签之上的那一处（插件在标签栏下面，独立版在侧栏顶上）。
 */
export function taskBar(): string {
  return '<div class="tasks hidden" id="taskList"></div>';
}

/**
 * 工程页：页签条 + 各页的分组。
 *
 * `projectNav`（独立版工作台）：子页签由活动栏切，这里只画一条标题栏——当前那一页的名字（前端写）、存档点与刷新；
 * `#projectTabs` 仍是这一条（id 不换，前端照旧在它上面找刷新与存档点），`data-project-nav` 告诉前端页签不在这里。
 */
export function projectPane(opts: PaneOptions = {}): string {
  const tools = `    <button class="icon-btn" data-form="trash" aria-label="回收站" title="回收站：按原路径和删除时间查找、预览并恢复误删文件（只读浏览，不提供永久删除）">♻</button>
    <button class="icon-btn" data-form="checkpoints" aria-label="存档点" title="存档点：整本书存一版、看之后改了哪几份，整本或单份退回去（不调模型）。全书替换、从已写正文补齐这类批量动作之前会自动存一个">⚑</button>
    <button class="icon-btn" data-action="refresh" title="刷新">⟳</button>`;
  if (opts.projectNav) {
    return `<section class="pane" id="pane-project" data-project-nav="activity">
  <div class="project-tabs project-head" id="projectTabs">
    <span class="project-title" id="projectTitle">章节</span>
    <span class="spacer"></span>
${tools}
  </div>
  <div class="project-body" id="projectBody"></div>
</section>`;
  }
  return `<section class="pane" id="pane-project">
  <div class="project-tabs" id="projectTabs" role="tablist" aria-label="工程分类">
    <!-- 五个页签：章节、角色、设定、叙事线各占一页，其余（故事架构、文风与摘要）留在「概览」。各页的内容由
         view/project/index.ts 装进 #projectBody 里对应的 .project-panel。新建角色卡、设定在对应分组的右键里。
         右边刷新的左边是存档点（⚑，2026-10-20）：整本书存一版、看改了什么、整本或单份退回，不调模型；
         弹窗在 media/src/view/checkpoints.ts。只放一个图标，与刷新并排（独立版的「文件」菜单里另有一项「存档点…」）。 -->
    <button class="project-tab active" id="projectTab-overview" data-project-tab="overview" role="tab" aria-selected="true">概览</button>
    <button class="project-tab" id="projectTab-chapters" data-project-tab="chapters" role="tab" aria-selected="false" tabindex="-1">章节</button>
    <button class="project-tab" id="projectTab-characters" data-project-tab="characters" role="tab" aria-selected="false" tabindex="-1">角色</button>
    <button class="project-tab" id="projectTab-lore" data-project-tab="lore" role="tab" aria-selected="false" tabindex="-1">设定</button>
    <button class="project-tab" id="projectTab-threads" data-project-tab="threads" role="tab" aria-selected="false" tabindex="-1">叙事线</button>
    <span class="spacer"></span>
${tools}
  </div>
  <div class="project-body" id="projectBody"></div>
</section>`;
}

/**
 * 文件页：磁盘上真实的目录结构，含 `.novelwarden/` 等点开头的文件夹。
 *
 * 目前只有独立版装配它——插件形态由 VS Code 自己的资源管理器承担这件事。
 * 放在这里而不是放进独立版壳，是为了第四个壳想要它时直接装配，不必去抄。
 */
export function filesPane(opts: PaneOptions = {}): string {
  return `<section class="pane" id="pane-files"${opts.systemOpen ? ' data-system-open' : ''}>
  <div class="fx-toolbar">
    <span class="fx-title">资源管理器</span>
    <span class="spacer"></span>
    <button class="icon-btn" id="filesReveal" title="定位编辑器里当前的文件">◎</button>
    <button class="icon-btn" id="filesCollapse" title="全部折叠">⌃</button>
    <button class="icon-btn" id="filesRefresh" title="刷新">⟳</button>
  </div>
  <div class="fx-body" id="filesBody"></div>
  <div class="hint fx-foot">这里是工程目录的原样结构，含 <code>.novelwarden/</code> 等点开头的文件夹。文本文件在内置编辑器里打开，${opts.systemOpen ? '其余交系统程序' : '其余的这里打不开'}。</div>
</section>`;
}

/**
 * 版本页（只有独立版装配：内容由 editor.js 的 `editor/versions.ts` 画）：上面全书改动（跟一个存档点比改过的文件），下面编辑区
 * 当前那份文件的时间线（还没保存的改动、快照、存档点里的样子），点一行在编辑区开对比标签。
 */
export function versionsPane(): string {
  return `<section class="pane" id="pane-versions">
  <div class="vs-toolbar">
    <span class="vs-title">版本</span>
    <span class="spacer"></span>
    <button class="icon-btn" id="versionsSave" title="现在存一版：把磁盘上现在这一份存下来（编辑器里没保存的修改不在里面）">＋</button>
    <button class="icon-btn" id="versionsRefresh" title="刷新">⟳</button>
  </div>
  <div class="vs-body" id="versionsBody"></div>
  <div class="hint vs-foot" id="versionsFoot"></div>
</section>`;
}

/** 历史页：会话列表。 */
export function historyPane(): string {
  return `<section class="pane" id="pane-history">
  <div class="pane-head">
    <span>对话历史</span>
    <span class="meta" id="historyMeta"></span>
  </div>
  <div class="hint">会话保存在 <code>.novelwarden/sessions/</code>，可随工程一起提交。</div>
  <ul class="sessions" id="sessionList"></ul>
</section>`;
}

/** 日志页：过滤工具栏 + 日志体。 */
export function logsPane(): string {
  return `<section class="pane" id="pane-logs">
  <div class="log-toolbar">
    <select id="logLevel" title="只显示这一级别以上的日志">
      <option value="debug">全部（含调试）</option>
      <option value="info" selected>信息及以上</option>
      <option value="warn">警告及以上</option>
      <option value="error">仅错误</option>
    </select>
    <input type="search" id="logFilter" placeholder="过滤关键字…">
    <label class="log-follow"><input type="checkbox" id="logFollow" checked>自动滚动</label>
    <span class="spacer"></span>
    <span class="meta" id="logMeta"></span>
    <button class="chip-btn" id="logEarlierBtn" title="从工程数据库里读更早的日志（重启前的也在）">加载更早</button>
    <button class="chip-btn" id="logCopyBtn" title="复制当前筛选出的日志">复制</button>
    <button class="chip-btn" id="logClearBtn" title="清空日志缓冲">清空</button>
  </div>
  <div class="log-body" id="logBody"></div>
</section>`;
}

/**
 * 设置页：服务商与模型、默认模型、高级设置（分档 / 任务档位 / 请求调度）、上下文管理。
 *
 * 存储说明对两个壳是同一句话——插件壳在迁移之后也用 `FileConfigStore`
 * （`~/.novelwarden/config.json`）。这里**不再按壳分叉**：从前那句「设置写入工作区
 * settings.json」只在独立版才被前端改掉，于是插件形态长期显示着一句不成立的话。
 */
export function settingsPane(opts: PaneOptions = {}): string {
  const nativeBtn = opts.nativeSettings
    ? '\n    <button class="link" id="nativeSettingsBtn">在 VS Code 设置中打开</button>'
    : '';
  const windowSection = opts.multiWindow
    ? `
    <div class="pane-head"><span>窗口</span></div>
    <div class="hint">
      每个浏览器窗口各开一个工程，互不干扰。开着这一项时，在已经开着工程的窗口里再打开别的工程（打开文件夹、新建工程、最近打开），
      会开一个新窗口，当前窗口不动；关掉则换掉当前窗口里的工程。空窗口里打开总是用当前窗口。
      外部 Agent 经 MCP 调用时，地址带 <code>?project=&lt;工程目录&gt;</code> 就落到那个工程，不带就落到最近操作的那个窗口。
    </div>
    <div class="grid">
      <label class="field"><span>新窗口中打开项目</span><input type="checkbox" id="setOpenInNewWindow"></label>
    </div>
    <div class="pane-head"><span>操作记录</span></div>
    <div class="hint">
      记下你怎么点这个界面：点了哪颗按钮、有没有反应、哪些面板打开又马上关掉，用来找出难用的地方。
      不记正文、输入的字、搜索词、书名、章名、人名和路径；只存在运行服务的这台机器上，留 30 天，不上传。
      开着时按 <code>F9</code>（或「帮助 → 这里不好用…」）可以随手写一句，这句话会原样存下。
    </div>
    <div class="grid">
      <label class="field"><span>记录界面操作</span><input type="checkbox" id="setUsageTrace"></label>
    </div>
    <div class="git-sync-box">
      <span class="git-sync-detail" id="usageDetail">还没有记录</span>
      <button type="button" class="secondary small hidden" id="usageExportBtn">导出</button>
      <button type="button" class="secondary small hidden" id="usageClearBtn">清空</button>
    </div>`
    : '';
  const generalPanel = `

  <div class="settings-panel" id="settingsPanelGeneral" data-settings-panel="general" role="tabpanel" aria-labelledby="settingsTabGeneral">
    <div class="pane-head"><span>Git 自动同步</span><span class="meta">当前工程</span></div>
    <div class="hint">
      开启后，保存文件或完成一次「同步章节」时，按节流（默认 30 秒内合并为一次）自动执行 <code>git add -A &amp;&amp; git commit</code>；
      配了远端时在空闲时先拉取、合进远端的新提交，再 <code>push</code>。两边改了同一处合不上时，你的文件不会动，会提示你去终端合并。
      默认排除日志库、临时文件、<code>sessions/</code> 与 <code>.trash/</code>（仅停止跟踪，保留本地文件与既有历史）。
      此项记在当前工程的 <code>.novelwarden/project.json</code>，切换即刻生效。
    </div>
    <div class="grid">
      <label class="field"><span>自动同步</span><input type="checkbox" id="setGitAutoSync"></label>
    </div>
    <div class="git-sync-box" id="gitSyncBox">
      <span class="git-sync-badge" id="gitSyncBadge">已关闭</span>
      <span class="git-sync-detail" id="gitSyncDetail"></span>
      <button type="button" class="secondary small hidden" id="gitSyncNowBtn">立即同步</button>
    </div>
    <div class="pane-head"><span>同步前先判断改动</span><span class="meta">当前工程</span></div>
    <div class="hint">
      开启后，同步过、之后又改了正文的章，同步前先花 1 次调用问模型：这次改动影不影响剧情。不影响就直接标回已同步，
      省下一整章的 3–4 次；影响再完整同步。只改了几个字（不超过 50 字、没碰到人名与设定）的章本来就按已同步算，不用问。
      此项记在当前工程的 <code>.novelwarden/project.json</code>，切换即刻生效。
    </div>
    <div class="grid">
      <label class="field"><span>先判断改动</span><input type="checkbox" id="setSyncJudge"></label>
    </div>${windowSection}
  </div>`;
  return `<section class="pane" id="pane-settings">
  <div class="settings-subtabs" role="tablist" aria-label="设置分类">
    <button class="settings-subtab active" id="settingsTabModels" data-settings-tab="models" role="tab" aria-selected="true" aria-controls="settingsPanelModels">模型配置</button>
    <button class="settings-subtab" id="settingsTabContext" data-settings-tab="context" role="tab" aria-selected="false" aria-controls="settingsPanelContext">上下文管理</button>
    <button class="settings-subtab" id="settingsTabGeneral" data-settings-tab="general" role="tab" aria-selected="false" aria-controls="settingsPanelGeneral">通用</button>
${opts.hostedAgents ? '    <button class="settings-subtab" id="settingsTabAgents" data-settings-tab="agents" role="tab" aria-selected="false" aria-controls="settingsPanelAgents">托管 Agent</button>\n' : ''}  </div>

  <div class="settings-panel active" id="settingsPanelModels" data-settings-panel="models" role="tabpanel" aria-labelledby="settingsTabModels">
    <div class="pane-head">
      <span>服务商与模型</span>
      <span class="meta" id="providerCount"></span>
    </div>
    <div class="hint">
      模型用「前缀/模型名」引用，前缀是服务商 id。同一个模型走不同渠道就是两条：
      <code>glm/glm-4-plus</code> 与 <code>openrouter/z-ai/glm-4.6</code>。
      模型名本身可以带斜杠，只在第一个斜杠处切分。窗口与输出上限在每个模型里单独配置。
    </div>

    <div id="providerList"></div>

    <div class="actions">
      <button class="secondary" id="addProviderBtn">＋ 添加服务商</button>
    </div>

    <div class="pane-head"><span>默认模型</span></div>
    <div class="hint">
      工程页的同步、提取角色卡、生成设定、提取文风等操作用这份列表：<b>串行时用第一个</b>，失败会自动换用后面的重试；
      <b>并发时在列表里轮转</b>做负载均衡。对话页随时可在输入框旁的下拉框里切换——切换等于把那个模型提到列表首位。
    </div>
    <div id="defaultModelList"></div>

    <button type="button" class="settings-advanced-toggle" id="settingsAdvancedToggle" aria-expanded="false" aria-controls="settingsAdvanced">
      <span class="caret">▸</span>
      <span class="settings-advanced-title">高级设置</span>
      <span class="meta">模型分档 · 任务档位 · 请求与调度</span>
    </button>
    <div id="settingsAdvanced" hidden>
      <div class="pane-head"><span>模型分档</span></div>
      <div class="hint">
        简单大量的活交给便宜模型，困难的活交给聪明模型。<b>每档留空就沿用上面的「默认模型」</b>——
        三档都不配，行为和不分档时完全一样。每档也是一份有序清单：串行用第一个，失败自动换用<b>同档</b>其余模型，
        并发时在档内轮转。<b>换人只在档内发生</b>，快速档失败不会偷偷升级到精标档去烧贵 token。
        对话页续写不受分档影响，始终用你在输入框旁选的那个模型。
      </div>
      <div class="tier-grid">
        <div class="tier-block">
          <div class="tier-head"><span class="tier-name">快速档</span><span class="tier-hint">便宜、快，用于量大而单次简单的活</span></div>
          <div id="tierModelList-fast"></div>
        </div>
        <div class="tier-block">
          <div class="tier-head"><span class="tier-name">均衡档</span><span class="tier-hint">折中，用于量不小但质量也要紧的活</span></div>
          <div id="tierModelList-balanced"></div>
        </div>
        <div class="tier-block">
          <div class="tier-head"><span class="tier-name">精标档</span><span class="tier-hint">最聪明的模型，用于一次定调、错了代价大的活</span></div>
          <div id="tierModelList-quality"></div>
        </div>
      </div>

      <div class="pane-head"><span>任务档位</span></div>
      <div class="hint">每项工程页任务归在哪一档，或直接指定某一个模型。标「默认」的是内置推荐档位，按调用次数与单次难度定的。</div>
      <div id="taskTierTable"></div>

      <div class="pane-head"><span>请求与调度</span></div>
      <div class="hint">并发与重试只作用于工程页批量任务；对话页续写始终单请求、严格使用当前选中的模型。超时按「多久没收到数据」计，流式输出期间不会触发。</div>
      <div class="grid">
        <label class="field"><span>温度</span><input type="number" id="setTemperature" min="0" max="2" step="0.1"></label>
        <label class="field"><span>请求超时（毫秒）</span><input type="number" id="setRequestTimeoutMs" min="10000" step="10000"></label>
        <label class="field"><span>并发请求数</span><input type="number" id="setConcurrency" min="1" max="16"></label>
        <label class="field"><span>换模型重试次数</span><input type="number" id="setFallbackAttempts" min="0" max="5"></label>
      </div>
    </div>
  </div>

  <div class="settings-panel" id="settingsPanelContext" data-settings-panel="context" role="tabpanel" aria-labelledby="settingsTabContext">
    <div class="pane-head"><span>上下文详细度</span></div>
    <div class="hint">每一次调用带多少前文与设定：写正文、自由讨论，以及提取文风与角色、排叙事线、同步判线都按它。级别越高带得越多、越贵；任何一级都不改调用次数。预算不足时仍会按明细中说明的顺序降级或省略。</div>
    <div class="grid">
      <label class="field"><span>上下文详细度</span><select id="setContextDetail"></select></label>
    </div>
    <div class="hint" id="contextDetailHint"></div>

    <div class="pane-head"><span>全文大纲</span></div>
    <div class="hint">重建全文大纲时，同步过的各章细纲按这个数量分批，每批写成一段，按章号拼成全文大纲。</div>
    <div class="grid">
      <label class="field"><span>每批章数</span><input type="number" id="setSummaryBatchSize" min="3"></label>
    </div>

    <div class="pane-head"><span>写前简报</span></div>
    <div class="hint">外部 agent 写章前调 brief 拿简报，<code>maxChars</code> 最多能要多少字（1000–100000，缺省 24000）；超了按这个上限算。不传 <code>maxChars</code> 时按 12000（上限更小时按上限）。</div>
    <div class="grid">
      <label class="field"><span>字数上限</span><input type="number" id="setBriefCharsCap" min="1000" max="100000" step="1000"></label>
    </div>
  </div>${generalPanel}

${opts.hostedAgents ? `
  <div class="settings-panel" id="settingsPanelAgents" data-settings-panel="agents" role="tabpanel" aria-labelledby="settingsTabAgents">
    <div class="pane-head">
      <span>已探测的托管 Agent</span>
      <button type="button" class="secondary small" id="refreshAgentsBtn">刷新</button>
    </div>
    <div class="hint">
      托管 Agent 以子进程方式在 Agent 页里工作，本工程能力经 <code>novelwarden-project</code> MCP 注入，写盘操作自动留存快照并可随时撤销。
    </div>
    <div id="agentHarnessList"></div>

    <div class="pane-head"><span>内置 Agent 命令行覆盖</span></div>
    <div class="hint">
      留空使用默认命令；若可执行文件不在 PATH 中或需要附加参数与环境变量，可在此覆盖。
    </div>
    <div id="agentOverridesList"></div>

    <div class="pane-head"><span>自定义 Agent</span></div>
    <div class="hint">
      添加其他支持 ACP 协议的本地代理进程。为避免绕过改动账与撤销，仅提供声明已自行锁定写盘与执行的自定义 Agent。
    </div>
    <div id="agentCustomList"></div>
    <div class="actions">
      <button type="button" class="secondary" id="addCustomAgentBtn">＋ 添加自定义 Agent</button>
    </div>

    <div class="pane-head"><span>额外 MCP 服务</span></div>
    <div class="hint">
      除本工程自动注入的 <code>novelwarden-project</code> 外，可额外挂接其他 HTTP 或 stdio 形态的 MCP 服务。
    </div>
    <div id="agentMcpList"></div>
    <div class="actions">
      <button type="button" class="secondary" id="addAgentMcpBtn">＋ 添加 MCP 服务</button>
    </div>

    <div class="pane-head"><span>运行与回收</span></div>
    <div class="grid">
      <label class="field"><span>启动超时（毫秒）</span><input type="number" id="setAgentStartTimeoutMs" min="5000" max="600000" step="1000"></label>
      <label class="field"><span>空闲回收（分钟）</span><input type="number" id="setAgentIdleMinutes" min="1" max="1440" step="1"></label>
      <label class="field"><span>同时存活上限</span><input type="number" id="setAgentMaxLive" min="1" max="20" step="1"></label>
    </div>
  </div>
` : ''}
  <div class="actions" id="settingsSaveRow">
    <button class="primary" id="saveSettingsBtn">保存设置</button>${nativeBtn}
  </div>
  <div class="hint" id="settingsStorageHint">设置写入 <code>~/.novelwarden/config.json</code>；API Key 存在 <code>~/.novelwarden/secrets.json</code>，不进配置文件。</div>
</section>`;
}

/** 服务商配置的模态框（设置页用）。 */
export function providerModal(): string {
  return `<div class="modal-overlay hidden" id="providerModal">
  <div class="modal">
    <div class="modal-head">
      <span class="modal-title" id="providerModalTitle">配置</span>
      <button class="icon-btn" id="providerModalClose" title="关闭">×</button>
    </div>
    <div class="modal-body" id="providerModalBody"></div>
  </div>
</div>`;
}

/**
 * 覆盖审阅的段级 diff / 合并视图（五期 W11，只有独立版放它：插件用 VS Code 自己的 diff 编辑器）。
 * 内容由 media/src/view/merge.ts 按 `prompt kind: 'merge'` 填。
 */
export function mergeModal(): string {
  return `<div class="modal-overlay merge-overlay hidden" id="mergeModal">
  <div class="modal merge-modal" role="dialog" aria-labelledby="mergeTitle">
    <div class="modal-head">
      <span class="modal-title" id="mergeTitle">对比</span>
      <span class="merge-progress" id="mergeProgress"></span>
      <button class="secondary small" id="mergeAllOld">全部保留原文</button>
      <button class="secondary small" id="mergeAllNew">全部采用新版</button>
    </div>
    <div class="hint merge-path" id="mergePath"></div>
    <div class="modal-body merge-body" id="mergeBody"></div>
    <div class="actions merge-foot">
      <span class="hint merge-foot-hint" id="mergeHint"></span>
      <button class="secondary" id="mergeDiscard">放弃</button>
      <button class="primary" id="mergeApply">写入合并结果</button>
    </div>
  </div>
</div>`;
}

/** toast 的落点。前端往里填内容。 */
export function toastSlot(): string {
  return '<div class="toast hidden" id="toast"></div>';
}
