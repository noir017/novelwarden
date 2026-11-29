import * as vscode from 'vscode';
import * as path from 'node:path';
import { initProjectFlow, newPlotFlow } from '../../core/actions';
import { createAcpRuntime } from '../../core/acp';
import { characterChoices, plotChoices } from '../../core/choices';
import { ChatController, createMcpBackend } from '../../core/controller';
import { promoteModel, readAgentRuntimeConfig, setLegacyConfigReader } from '../../core/config';
import { extractCharacters, newCharacter, newLore } from '../../core/features/characters';
import { updateCharacterCard } from '../../core/features/characterCard';
import { buildLoreEntries, integrateLore, organizeLore } from '../../core/features/lore';
import { recordLore } from '../../core/features/loreRecord';
import { newFolder, sectionRoots } from '../../core/files/fileOps';
import { extractStyle } from '../../core/features/style';
import { rebuildGlobalSummary, syncSummaries } from '../../core/features/summarize';
import { finalizeChapterTask } from '../../core/features/finalize';
import { getHost, initHost } from '../../core/host';
import { addLogSink, describeError, formatLogEntry, recentLogs, scoped } from '../../core/runtime/logger';
import { clearApiKey, initSecrets, pickModelRef, promptForApiKey, registerProviderFactory } from '../../core/llm/registry';
import { NovelProject } from '../../core/model/project';
import { providerLabel } from '../../core/model/providers';
import { parsePlotFileName } from '../../core/model/plotFile';
import { Chapter } from '../../core/model/types';
import { ChatPanel } from './chatPanel';
import { ChatViewProvider } from './chatViewProvider';
import { quickContinue } from './quickContinue';
import { legacySettingsReader, migrateVscodeSettings } from './migrate';
import { FileConfigStore, FileSecretStore } from '../../core/stores';
import { VsCodeHost } from './vscodeHost';
import { VsCodeLmProvider } from './vscodeLmProvider';
import { VscodeMcpServer } from './mcpServer';
import { OUTLINE_SCHEME, OutlineFileSystem } from './outlineFs';

const log = scoped('插件');
/** 扩展停用时的收尾回调（关掉控制器、托管 agent 子进程与本机 MCP 服务）。 */
let activeTeardown: (() => void) | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  // 输出面板要最先建：激活途中（迁移、offerMigration）就已经在打日志了，
  // 晚注册的话那几条只进缓冲、不进面板。缓冲里的先补一遍即可。
  registerOutputChannel(context);

  // 老用户的 settings.json / SecretStorage 一次性搬到 ~/.novelwarden/，之后双壳共用文件后端。
  await migrateVscodeSettings(context.secrets);
  initHost(new VsCodeHost(new FileConfigStore()));
  setLegacyConfigReader(legacySettingsReader);
  initSecrets(new FileSecretStore());
  registerProviderFactory((active) => new VsCodeLmProvider(active.model.name, providerLabel(active.profile)));

  const project = currentProject();
  log.info(
    `插件已激活${project ? '' : '（无工作区）'}`,
    project ? `工程根 ${project.root}` : '打开一个文件夹后功能才可用'
  );
  if (project) {
    await offerMigration(project);
  }
  const chat = project ? new ChatController(project) : undefined;

  if (project && chat) {
    const mcpServer = new VscodeMcpServer(project.root, createMcpBackend(chat));
    chat.attachAgents({
      runtime: createAcpRuntime(() => readAgentRuntimeConfig()),
      mcpEndpoint: (origin) => mcpServer.endpoint(origin),
    });
    let tornDown = false;
    const teardown = () => {
      if (tornDown) {
        return;
      }
      tornDown = true;
      chat.dispose();
      mcpServer.dispose();
    };
    activeTeardown = teardown;

    const viewProvider = new ChatViewProvider(context.extensionUri, chat);
    context.subscriptions.push(
      vscode.window.registerWebviewViewProvider(ChatViewProvider.viewType, viewProvider, {
        // 侧边栏被折叠时保留 webview 状态，否则草稿和流式内容会丢。
        webviewOptions: { retainContextWhenHidden: true },
      }),
      { dispose: teardown }
    );
    if (vscode.workspace.onDidChangeWorkspaceFolders) {
      context.subscriptions.push(
        vscode.workspace.onDidChangeWorkspaceFolders(() => {
          const nextRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
          if (nextRoot !== project.root) {
            log.info('工作区已变更，关闭托管 agent 子进程与本机 MCP 服务');
            chat.agents.dispose();
            mcpServer.dispose();
          }
        })
      );
    }
  } else {
    // 没有工作区就没有 controller，但视图仍在活动栏里挂着。
    // 不注册 provider 的话它会一直空转，用户看不出是缺了什么。
    context.subscriptions.push(
      vscode.window.registerWebviewViewProvider(ChatViewProvider.viewType, {
        resolveWebviewView(view) {
          view.webview.html = NO_WORKSPACE_HTML;
        },
      })
    );
  }

  if (project) {
    await setInitializedContext(project);
    registerWatcher(context, project, chat);
    registerOutlineFs(context, project);
    if (chat) {
      context.subscriptions.push(
        vscode.workspace.onDidSaveTextDocument((doc) => {
          if (doc.uri.scheme !== 'file') {
            return;
          }
          const rel = project.relPath(doc.uri.fsPath);
          if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
            chat.notifyFileSaved(rel);
          }
        })
      );
    }
  }

  const refresh = async () => {
    project?.invalidate();
    await chat?.pushState();
    if (project) {
      await setInitializedContext(project);
    }
  };

  const register = (command: string, handler: (...args: any[]) => unknown) => {
    context.subscriptions.push(
      vscode.commands.registerCommand(command, async (...args: any[]) => {
        try {
          await handler(...args);
        } catch (err) {
          if ((err as Error)?.name === 'CancelledError') {
            return;
          }
          // 命令是最外层：到这里还没被接住的异常，除了弹窗还要留在日志里。
          // 弹窗走 Host.toast 而不是直接调 window.showErrorMessage——壳自己的
          // 提示也该经那一个出口，否则「提示长什么样」会有两份实现。
          log.error(`命令 ${command} 执行失败：${describeError(err)}`, err);
          getHost().toast(describeError(err), 'error');
        }
      })
    );
  };

  // ---------------------------------------------------------------- 工程

  register('novel.initProject', async () => {
    const target = await requireProject();
    if (!target) {
      return;
    }
    await initProjectFlow(target, workspaceName());
    await refresh();
  });

  register('novel.refresh', refresh);

  register('novel.openFile', async (relPath: string) => {
    const target = currentProject();
    if (!target || !relPath) {
      return;
    }
    const uri = vscode.Uri.file(target.pathOf(relPath));
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), {
      viewColumn: vscode.ViewColumn.One,
      preview: false,
    });
  });

  register('novel.newPlot', async () => {
    const target = await requireProject();
    if (!target) {
      return;
    }
    // 有面板就走面板那条路：建完会落到这一章的当前步骤（多半是「写第 N 章细纲」）。
    // 没有面板（无工作区时 controller 不存在）只建文件。
    if (chat) {
      await chat.newPlotFromCommand();
    } else {
      await newPlotFlow(target);
    }
    await refresh();
  });

  register('novel.newCharacter', async () => {
    const target = await requireProject();
    if (target) {
      await newCharacter(target);
      await refresh();
    }
  });

  register('novel.newLore', async () => {
    const target = await requireProject();
    if (target) {
      await newLore(target);
      await refresh();
    }
  });

  register('novel.newFolder', async () => {
    const target = await requireProject();
    if (!target) {
      return;
    }
    // 命令面板没有落点，先问建到哪个区——与工程页工具栏上的按钮同一条路径。
    const section = await getHost().pick(
      sectionRoots(target).map((s) => ({ label: s.label, detail: `${s.root}/`, value: s.section })),
      '在哪个区新建文件夹？'
    );
    if (section) {
      await newFolder(target, section);
      await refresh();
    }
  });

  // ---------------------------------------------------------------- 模型

  register('novel.setApiKey', (providerId?: string) => promptForApiKey(providerId));
  register('novel.clearApiKey', (providerId?: string) => clearApiKey(providerId));

  register('novel.selectModel', async () => {
    const ref = await pickModelRef();
    if (!ref) {
      return;
    }
    await promoteModel(ref);
    await chat?.pushState();
    getHost().toast(`已切换到 ${ref}`);
  });

  // ---------------------------------------------------------------- 续写

  register('novel.continue', async () => {
    const target = await requireProject();
    if (target) {
      await vscode.commands.executeCommand(`${ChatViewProvider.viewType}.focus`);
    }
  });

  register('novel.openChatInEditor', async () => {
    const target = await requireProject();
    if (target && chat) {
      ChatPanel.show(context.extensionUri, chat);
    }
  });

  register('novel.newSession', async () => {
    const target = await requireProject();
    if (target && chat) {
      await vscode.commands.executeCommand(`${ChatViewProvider.viewType}.focus`);
      await chat.newSessionFromCommand();
    }
  });

  register('novel.openSettings', async () => {
    await vscode.commands.executeCommand(`${ChatViewProvider.viewType}.focus`);
    await chat?.showTab('settings');
  });

  register('novel.openProject', async () => {
    await vscode.commands.executeCommand(`${ChatViewProvider.viewType}.focus`);
    await chat?.showTab('project');
  });

  register('novel.openLogs', async () => {
    await vscode.commands.executeCommand(`${ChatViewProvider.viewType}.focus`);
    await chat?.showTab('logs');
  });

  register('novel.showOutputChannel', () => {
    // 面板里的日志与网页里的是同一份，只是这条走 VS Code 原生输出面板，
    // 可以跟其他扩展的日志并排看，也能整段复制。
    outputChannel?.show(true);
  });

  register('novel.addSelectionToChat', async () => {
    const target = await requireProject();
    if (!target || !chat) {
      return;
    }
    if (!(await chat.addSelectionFromCommand())) {
      getHost().toast('请先在编辑器里选中一段文字。', 'error');
    }
  });

  register('novel.quickContinue', async () => {
    const target = await requireProject();
    if (target) {
      await quickContinue(target);
      await refresh();
    }
  });

  // ---------------------------------------------------------------- 总结

  register('novel.summarizePlot', async (arg?: number | { plotNo?: number }) => {
    const target = await requireProject();
    if (!target) {
      return;
    }

    const no = typeof arg === 'number' ? arg : arg?.plotNo;
    const chapter = no !== undefined ? await target.getChapter(no) : await pickChapter(target);
    if (!chapter) {
      return;
    }

    // 定稿 = 照正文更新细纲（带连续性事实）+ 出场角色的当前状态 + 叙事线，与工程页、主按钮同一份。
    await finalizeChapterTask(target, chapter);
    await refresh();
  });

  register('novel.syncSummaries', async () => {
    const target = await requireProject();
    if (target) {
      await syncSummaries(target);
      await refresh();
    }
  });

  register('novel.rebuildGlobalSummary', async () => {
    const target = await requireProject();
    if (target) {
      await rebuildGlobalSummary(target);
      await refresh();
    }
  });

  register('novel.extractCharacters', async () => {
    const target = await requireProject();
    if (target) {
      await extractCharacters(target);
      await refresh();
    }
  });

  // 设定名录：补记 / 建条目 / 整合 / 按目录整理。工程页设定组的右键走的是同一批 core 流程。
  const loreCommands: [string, (project: NovelProject) => Promise<void>][] = [
    ['novel.recordLore', (p) => recordLore(p)],
    ['novel.buildLore', (p) => buildLoreEntries(p)],
    ['novel.integrateLore', (p) => integrateLore(p)],
    ['novel.organizeLore', (p) => organizeLore(p)],
  ];
  for (const [id, run] of loreCommands) {
    register(id, async () => {
      const target = await requireProject();
      if (target) {
        await run(target);
        await refresh();
      }
    });
  }

  /**
   * 更新单个角色的档案。命令面板入口——工程页的角色行右键走的是同一条
   * core 流程（controller 的 characterAction），两处行为不会分叉。
   *
   * 出场章节由定稿过的细纲自动关联，所以这里只需要问「更新谁」。清单（含「＋N 章待读」）
   * 由 core/choices.ts 算，这里只负责把它交给宿主的选择器。
   */
  register('novel.updateCharacterCard', async () => {
    const target = await requireProject();
    if (!target) {
      return;
    }
    const choices = await characterChoices(target);
    if (choices.length === 0) {
      getHost().toast('还没有角色卡。可先运行「Novel: 提取/更新角色卡」。');
      return;
    }
    const relPath = await getHost().pick(choices, '更新哪个角色的档案？');
    if (relPath) {
      await updateCharacterCard(target, relPath);
      await refresh();
    }
  });

  register('novel.extractStyle', async () => {
    const target = await requireProject();
    if (target) {
      await extractStyle(target);
      await refresh();
    }
  });
}

export function deactivate(): void {
  ChatPanel.disposeInstance();
  const teardown = activeTeardown;
  activeTeardown = undefined;
  teardown?.();
}

// ---------------------------------------------------------------- 日志

/** 「Novelwarden」输出面板。整个插件生命周期内只有一个。 */
let outputChannel: vscode.OutputChannel | undefined;

/**
 * 把 core 的日志接到 VS Code 的输出面板上。
 *
 * 缓冲里已有的先补一遍：这个函数在 activate 最开头调用，但迁移、
 * 配置读取等模块在 import 期就可能打过日志了。
 */
function registerOutputChannel(context: vscode.ExtensionContext): void {
  const channel = vscode.window.createOutputChannel('Novelwarden');
  outputChannel = channel;
  for (const entry of recentLogs()) {
    channel.appendLine(formatLogEntry(entry));
  }
  context.subscriptions.push(
    channel,
    addLogSink((entry) => channel.appendLine(formatLogEntry(entry)))
  );
}

// ---------------------------------------------------------------- 辅助

/** 以当前工作区第一个文件夹为根打开工程实例；没有工作区则 undefined。 */
function currentProject(): NovelProject | undefined {
  const folder = vscode.workspace.workspaceFolders?.[0];
  return folder ? NovelProject.open(folder.uri.fsPath) : undefined;
}

/** 需要工作区的命令用这个：缺工作区时提示一次。 */
async function requireProject(): Promise<NovelProject | undefined> {
  const project = currentProject();
  if (!project) {
    getHost().toast('请先打开一个工作区文件夹。', 'error');
  }
  return project;
}

/** 无工作区时的占位页。不加载脚本，CSP 收到最紧。 */
const NO_WORKSPACE_HTML = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
<style>
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size);
       color: var(--vscode-descriptionForeground); padding: 16px; line-height: 1.7; }
</style></head>
<body><p>请先打开一个文件夹作为工作区，Novelwarden 的所有数据都存在工作区里。</p></body></html>`;

/**
 * 0.1.x 把元数据放在 `.novel/`，0.2.x 起放在 `.novelforge/`。检测到任一旧目录就问一次
 * 是否改名到 `.novelwarden/`，不静默动用户的文件——那目录可能已经进了 Git。
 */
async function offerMigration(project: NovelProject): Promise<void> {
  if (!(await project.needsMigration())) {
    return;
  }
  log.warn('检测到旧版数据目录（.novelforge/ 或 .novel/）', `工程根 ${project.root}`);
  const pick = await getHost().confirm(
    '检测到旧版数据目录（.novelforge/ 或 .novel/），新版已改名为 .novelwarden/。要现在重命名吗？',
    ['重命名', '暂不']
  );
  if (pick !== '重命名') {
    log.info('用户选择暂不迁移目录');
    return;
  }
  try {
    await project.migrateLegacyDir();
    log.info('旧数据目录已重命名为 .novelwarden/');
    getHost().toast('已重命名为 .novelwarden/。若用 Git 管理，记得提交这次改名。');
  } catch (err) {
    log.error(`目录重命名失败：${describeError(err)}`, err);
    getHost().toast(`重命名失败（${describeError(err)}）。可手动把旧目录改名为 .novelwarden。`, 'error');
  }
}

/**
 * 监听章节与元数据变化，刷新面板。
 * 保存正文会改变 contentHash，从而让对应章节的定稿对不上（要重新定稿）。
 */
function registerWatcher(
  context: vscode.ExtensionContext,
  project: NovelProject,
  chat: ChatController | undefined
): void {
  let timer: NodeJS.Timeout | undefined;
  const schedule = () => {
    clearTimeout(timer);
    // 连续保存时合并刷新，避免频繁重算全部章节 hash。
    timer = setTimeout(() => {
      project.invalidate();
      void chat?.pushState();
    }, 250);
  };

  context.subscriptions.push(getHost().watch(project, schedule));
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('novel')) {
        schedule();
      }
    })
  );
}

/**
 * 情节大纲没有文件（各章细纲梗概的汇总）：挂一个只有它的虚拟文件系统（outlineFs.ts），`openFile` 开它时走这里。
 * 细纲变了就通知编辑器汇总变了。
 */
function registerOutlineFs(context: vscode.ExtensionContext, project: NovelProject): void {
  const fs = new OutlineFileSystem(project.root);
  const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(project.plotsDir, '**/*.md'));
  let timer: NodeJS.Timeout | undefined;
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => fs.touch(), 250);
  };
  watcher.onDidChange(touch);
  watcher.onDidCreate(touch);
  watcher.onDidDelete(touch);
  context.subscriptions.push(vscode.workspace.registerFileSystemProvider(OUTLINE_SCHEME, fs, { isCaseSensitive: true }), watcher);
}

async function setInitializedContext(project: NovelProject): Promise<void> {
  await vscode.commands.executeCommand(
    'setContext',
    'novelForge.initialized',
    await project.isInitialized()
  );
}

/**
 * 挑一章。清单构造在 core（`plotChoices`）；这里只多做一件宿主专属的事：
 * 当前编辑器正好开着某一章（正文或它的细纲）时不问，直接用它。
 */
async function pickChapter(project: NovelProject): Promise<Chapter | undefined> {
  const chapters = await project.listChapters();
  if (chapters.length === 0) {
    getHost().toast('还没有写过正文。写完一章再同步。');
    return undefined;
  }

  const active = vscode.window.activeTextEditor?.document.uri;
  if (active) {
    const rel = project.relPath(active.fsPath);
    // 正开着正文就用它；开着细纲时找回它镜像的那一章（细纲与正文相对路径相同），对不上再按章号认。
    const direct = chapters.find((c) => c.relPath === rel || project.plotPathForChapter(c.relPath) === rel);
    if (direct) {
      return direct;
    }
    const no = parsePlotFileName(path.basename(rel))?.no;
    const byNo = no === undefined ? undefined : chapters.find((c) => c.order === no);
    if (byNo) {
      return byNo;
    }
  }

  const no = await getHost().pick(await plotChoices(project), '选择要总结的章节');
  return no === undefined ? undefined : chapters.find((c) => c.order === no);
}

function workspaceName(): string {
  return vscode.workspace.workspaceFolders?.[0]?.name ?? '我的小说';
}
