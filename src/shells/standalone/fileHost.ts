import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { ConfigStore } from '../../core/config';
import {
  checkEditorFiles,
  FileConflictError,
  FileEditError,
  FileGoneError,
  isEditablePath,
  readFileForEditor,
  writeFileFromEditor,
} from '../../core/files/fileEditing';
import { Disposable, Host, InputOptions, MergeTextsOptions, PickChoice, ReviewOptions, ReviewVerdict } from '../../core/host';
import { CallAnswer, CallPrompt, normalizeCallChoice } from '../../core/model/callChoice';
import { isChapterFileName } from '../../core/model/chapterFile';
import { fileStamp } from '../../core/model/fs';
import { NovelProject } from '../../core/model/project';
import { locateQuote } from '../../core/model/quote';
import { Attachment } from '../../core/model/session';
import { EditorFileCheck, EditorFileView, EditorOpenIntent, EditorPane, OutMessage } from '../../core/protocol';
import { describeEditorFile } from '../../core/views/editorLabel';
import { describeError, scoped } from '../../core/runtime/logger';
import { shouldIgnoreChange } from '../../core/watchPolicy';
import { resolveInRoot } from '../../core/workspace/guard';
import { ArtifactKind, kindOfPath } from '../../core/workspace/kind';
import { PromptHub } from './promptHub';
import { openWithSystem } from './systemOpen';

const log = scoped('编辑器');

/** 一份文件此刻的戳（model/fs.ts 的 `fileStamp`）；读不到是 undefined。 */
const stampOf = (abs: string): Promise<string | undefined> => fsp.stat(abs).then(fileStamp, () => undefined);

/**
 * 独立 Web 服务壳的 Host 实现。
 *
 * 交互（input/confirm/pick）经 WebSocket 变成网页弹窗（PromptHub）；
 * 进度降级为 toast；文件监听用 fs.watch（失败退化为轮询）；
 * 「打开文件」交给网页里的内置编辑器，非文本文件才回落到系统默认程序。
 */
export class FileHost implements Host {
  readonly name = 'standalone' as const;
  readonly supportsVscodeLm = false;
  readonly prompts: PromptHub;
  /**
   * 用来回答「这份文件是不是某一章、它的草稿在哪」。
   * 只做纯路径推导，不缓存章节列表——那份缓存归 controller 持有的实例管。
   */
  private project: NovelProject | undefined;
  /** 小说工程根目录；openFile 据此解析相对路径。空窗口时没有。 */
  private root: string | undefined;
  /**
   * 编辑器存下的几份：绝对路径 → 存完那一刻的戳。存完控制器当场就刷新（`saveFile`），监听随后报来的还是这一份、
   * 戳也没变，就不必为它再整本刷一遍（{@link watch}）。
   */
  private readonly saved = new Map<string, string>();

  constructor(
    public readonly config: ConfigStore,
    private readonly broadcastMsg: (msg: OutMessage) => void,
    root?: string
  ) {
    this.prompts = new PromptHub(broadcastMsg);
    if (root) {
      this.bind(root);
    }
  }

  /** 绑到一个工程目录。热换时由 WorkspaceHub 调用。 */
  bind(root: string): NovelProject {
    this.saved.clear();
    this.root = root;
    this.project = NovelProject.open(root);
    return this.project;
  }

  /** 卸掉当前工程。空窗口。 */
  unbind(): void {
    this.root = undefined;
    this.project = undefined;
  }

  async input(opts: InputOptions): Promise<string | undefined> {
    const { value } = await this.prompts.ask({
      kind: 'input',
      title: opts.title ?? '输入',
      message: opts.prompt,
      placeholder: opts.placeHolder,
      value: opts.value,
      password: opts.password,
      multiline: opts.multiline,
    });
    if (value === undefined) {
      return undefined;
    }
    if (opts.validate) {
      const err = opts.validate(value);
      if (err) {
        this.toast(err, 'error');
        return this.input(opts);
      }
    }
    return value;
  }

  /** 网页确认框：一个 action 一颗按钮，回的是点的那颗上的字（标题取第一颗）。 */
  async confirm(message: string, actions: string[], opts?: { detail?: string }): Promise<string | undefined> {
    const { value } = await this.prompts.ask({ kind: 'confirm', title: actions[0] ?? '确认', message, value: opts?.detail, actions });
    return value !== undefined && actions.includes(value) ? value : undefined;
  }

  /** 同一个网页确认框，按钮上面多两个下拉框（模型、上下文详细度），回答另带作者的选择。 */
  async confirmCall(message: string, actions: string[], opts: { detail?: string; call: CallPrompt }): Promise<CallAnswer | undefined> {
    const { value, choice } = await this.prompts.ask({
      kind: 'confirm',
      title: actions[0] ?? '确认',
      message,
      value: opts.detail,
      actions,
      call: opts.call,
    });
    return value !== undefined && actions.includes(value) ? { action: value, choice: normalizeCallChoice(choice) ?? {} } : undefined;
  }

  async pick<T>(choices: PickChoice<T>[], title: string): Promise<T | undefined> {
    const labels = choices.map((c) => (c.description ? `${c.label}（${c.description}）` : c.label));
    const { value: picked } = await this.prompts.ask({ kind: 'pick', title, options: labels });
    if (!picked) {
      return undefined;
    }
    const idx = labels.indexOf(picked);
    return idx >= 0 ? choices[idx].value : undefined;
  }

  /** 网页里的本机目录选择器（`folderPicker.ts` 的选文件模式）：只列目录与这几种扩展名，回绝对路径。 */
  async pickHostFile(opts: { title: string; extensions: string[]; startDir?: string }): Promise<string | undefined> {
    const { value: picked } = await this.prompts.ask({
      kind: 'file',
      title: opts.title,
      value: opts.startDir ?? this.root,
      options: opts.extensions,
    });
    return picked || undefined;
  }

  /**
   * 长任务。**不再为每次进度弹 toast**——`core/runtime/progress.ts` 把同一份进度
   * 结构化推给了网页，工程页顶部有进度条与计时，逐条 toast 只会连着刷屏
   * 把别的提示盖掉。这里只负责给出 signal，以及把失败原因报出来。
   *
   * 取消：网页点进度条上的「停止」走 `cancelTask`，那边直接 abort
   * `runTask` 自己的 controller，因此这里不需要额外的取消入口。
   */
  async progress<T>(
    title: string,
    fn: (signal: AbortSignal, report: (message: string) => void) => Promise<T>
  ): Promise<T> {
    void title; // 展示名由 core/runtime/progress.ts 推给网页，这里用不上
    const abort = new AbortController();
    try {
      return await fn(abort.signal, () => undefined);
    } catch (err) {
      this.toast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }

  watch(project: NovelProject, onChange: () => void): Disposable {
    // 去抖：onChange 会触发 pushState，那是一次全量重扫（每章读盘算摘要新鲜度）。
    // 编辑器连续保存、Git 切分支这类操作会连着扔出十几个事件，逐个跑一遍没必要。
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    /** 这一阵子报来的名字（相对工程根）。 */
    const changed = new Set<string>();
    const settle = async (): Promise<void> => {
      const names = [...changed];
      changed.clear();
      if (!(await this.onlyJustSaved(project.root, names)) && !disposed) {
        onChange();
      }
    };
    const fire = (name: string): void => {
      changed.add(name);
      if (timer) {
        clearTimeout(timer);
      }
      timer = setTimeout(() => void settle(), 250);
    };

    // 优先 fs.watch（recursive）；不支持时退化为 1s 轮询。
    // 「哪些改动值得刷新」由 core 的 watchPolicy 说，这里只管机制。
    try {
      const watcher = fs.watch(project.root, { recursive: true }, (_event, filename) => {
        const name = String(filename ?? '');
        if (shouldIgnoreChange(name)) {
          return;
        }
        fire(name);
      });
      return {
        dispose: () => {
          disposed = true;
          if (timer) {
            clearTimeout(timer);
          }
          watcher.close();
        },
      };
    } catch {
      const timer2 = setInterval(() => {
        // 轮询兜底：目录可访问就触发一次刷新（pushState 内部会合并）。
        void fsp.stat(project.novelDir).then(onChange, () => undefined);
      }, 1000);
      return { dispose: () => clearInterval(timer2) };
    }
  }

  /**
   * 变的是不是只有编辑器刚存下、存完就没人再动过的那几份。拿不准（没报名字、是个目录、读不到）一律当不是：
   * 多刷一次只是慢，漏刷一次界面就停在旧内容上。
   */
  private async onlyJustSaved(root: string, names: readonly string[]): Promise<boolean> {
    for (const name of names) {
      const abs = path.resolve(root, name);
      const stamp = this.saved.get(abs);
      if (stamp === undefined || stamp !== (await stampOf(abs))) {
        return false;
      }
    }
    return names.length > 0;
  }

  /**
   * 「打开文件」。文本文件进网页的内置编辑器，其余（图片等）交系统默认程序。
   *
   * 这里刻意让 openFile 也走编辑器：controller 里「采纳写入后打开」
   * 「点章节名」「点上下文条目」全都调它，改这一处，三处都对。
   */
  async openFile(relPath: string, intent?: EditorOpenIntent): Promise<void> {
    if (isEditablePath(relPath)) {
      await this.openInEditor(relPath, undefined, intent);
      return;
    }
    await this.openExternal(relPath);
  }

  /**
   * 读一份快照广播给前端，网页里开标签页。失败只报错，不抛给 controller。
   * `intent`（临时标签 / 原位换掉）后端不看，原样带回 `editorOpen`，由内置编辑器决定新开还是复用。
   */
  async openInEditor(relPath: string, pane?: EditorPane, intent?: EditorOpenIntent): Promise<void> {
    if (!this.root) {
      this.broadcastMsg({ type: 'editorError', path: relPath, message: '请先打开文件夹' });
      return;
    }
    try {
      const file = await readFileForEditor(this.root, relPath);
      this.broadcastMsg({
        type: 'editorOpen',
        file: this.viewOf(file),
        pane,
        ...(intent?.preview ? { preview: true } : {}),
        ...(intent?.replace ? { replace: intent.replace } : {}),
      });
    } catch (err) {
      if (err instanceof FileEditError) {
        this.broadcastMsg({ type: 'editorError', path: relPath, message: err.message });
        return;
      }
      throw err;
    }
  }

  /** 「在旁边打开」= 开在第二块编辑区（草稿区）。 */
  async openBeside(relPath: string, intent?: EditorOpenIntent): Promise<void> {
    if (!isEditablePath(relPath)) {
      await this.openExternal(relPath);
      return;
    }
    await this.openInEditor(relPath, 'draft', intent);
  }

  /**
   * 推给内置编辑器的那一份：磁盘上读来的内容，加上后端才说得清的三样——草稿在哪（`draftPath`）、
   * 是什么（`kind`）、怎么称呼（`label`：标签上的短标记与名字、工具栏的面包屑）。`editorOpen` /
   * `editorSaved` / `editorDiskChanged` 三处同一个形状，漏一处前端就会在保存一次之后忘掉。
   */
  private viewOf(file: EditorFileView): EditorFileView {
    return {
      ...file,
      draftPath: this.draftPathOf(file.path),
      kind: this.kindOf(file.path),
      ...(this.project ? { label: describeEditorFile(this.project, file.path) } : {}),
    };
  }

  /**
   * 这份文件是章节正文时，给出它草稿的相对路径；否则 undefined。
   *
   * 「在章节根之下」由 draftRelPathFor 判定，「文件名像章节」由
   * isChapterFileName 判定——两半都复用现成的，不在这里写第三份规则。
   */
  private draftPathOf(rel: string): string | undefined {
    if (!this.project) {
      return undefined;
    }
    const draft = this.project.draftRelPathFor(rel);
    if (!draft || draft === rel) {
      return undefined;
    }
    return isChapterFileName(path.basename(rel)) ? draft : undefined;
  }

  /**
   * 这份文件在工程里是什么（`kindOfPath`，与网关同一张表）。前端据此分「正文」与其余文件
   * （Tab 缩进全角还是半角），不自己拿路径猜。没打开工程时 undefined，前端当非正文。
   */
  private kindOf(rel: string): ArtifactKind | undefined {
    return this.project ? kindOfPath(this.project, rel).kind : undefined;
  }

  /**
   * 保存编辑器内容。冲突不覆盖，改为把磁盘版本回给前端让用户取舍；带了基线而文件已经不在时
   * 也不重建（`FileGoneError` → `editorDiskGone`），作者答应了才带 `recreate` 再来。
   */
  async saveFromEditor(relPath: string, text: string, baseHash?: string, opts?: { recreate?: boolean; requestId?: string }): Promise<boolean> {
    const reply = opts?.requestId !== undefined ? { requestId: opts.requestId } : {};
    const root = this.root;
    if (!root) {
      this.broadcastMsg({ type: 'editorError', path: relPath, message: '请先打开文件夹', ...reply });
      return false;
    }
    try {
      const file = await writeFileFromEditor(root, relPath, text, baseHash, opts);
      // draftPath、kind 与 label 要一并带回：前端的保存分支只更新 text/hash，
      // 这里漏掉 draftPath 的话工具栏上的「草稿」按钮会在首次保存后消失。
      this.broadcastMsg({ type: 'editorSaved', file: this.viewOf(file), ...reply });
      const abs = path.resolve(root, file.path);
      const stamp = await stampOf(abs);
      if (stamp !== undefined) {
        this.saved.set(abs, stamp);
      }
      return true;
    } catch (err) {
      if (err instanceof FileGoneError) {
        this.broadcastMsg({ type: 'editorDiskGone', path: relPath, ...reply });
        return false;
      }
      if (err instanceof FileConflictError) {
        this.broadcastMsg({
          type: 'editorConflict',
          path: relPath,
          diskText: err.diskText,
          diskHash: err.diskHash,
          ...reply,
        });
        return false;
      }
      // 别的错（磁盘满、没有权限）也要有回执：编辑器等不到回执，这一份之后的保存就全排在它后头。
      log.error(`保存失败：${relPath}`, err);
      this.broadcastMsg({ type: 'editorError', path: relPath, message: describeError(err), ...reply });
      return false;
    }
  }

  /**
   * 核对编辑器里开着的几份文件（`checkEditorFiles`）。变了的推 `editorDiskChanged`（带 draftPath / kind，
   * 与 editorOpen 同一个形状），读不到的推 `editorDiskGone`，没变的什么都不推。
   */
  async checkEditorFiles(files: readonly EditorFileCheck[]): Promise<void> {
    if (!this.root) {
      return;
    }
    const report = await checkEditorFiles(this.root, files);
    for (const file of report.changed) {
      this.broadcastMsg({ type: 'editorDiskChanged', file: this.viewOf(file) });
    }
    for (const gone of report.gone) {
      this.broadcastMsg({ type: 'editorDiskGone', path: gone });
    }
  }

  /** 用系统默认程序打开（用户自己的编辑器 / 图片查看器）。 */
  async openExternal(relPath: string): Promise<void> {
    if (!this.root) {
      this.toast('请先打开文件夹', 'error');
      return;
    }
    let abs: string;
    try {
      abs = resolveInRoot(this.root, relPath);
    } catch (err) {
      this.toast(describeError(err), 'error');
      return;
    }
    if (await openWithSystem(abs)) {
      this.toast(`已用系统程序打开：${relPath}`);
    } else {
      this.toast(`这台机器上没有能打开文件的系统程序（服务跑在容器或服务器上时就是这样）：${relPath}`, 'error');
    }
  }

  toast(message: string, level: 'info' | 'error' = 'info'): void {
    this.broadcastMsg({ type: 'toast', message, level });
  }

  async selectionAttachment(project: NovelProject): Promise<Attachment | undefined> {
    void project;
    // 内置编辑器里选着字时前端已经把选区带上来了（controller 不会走到这里）；走到这里是没选中，弹粘贴框，存快照。
    const text = await this.input({
      title: '加入选区',
      prompt: '粘贴要引用的原文',
      multiline: true,
      placeHolder: '在编辑器里复制后粘贴到这里',
      validate: (v) => (v.trim() ? undefined : '不能为空'),
    });
    if (text === undefined) {
      return undefined;
    }
    return {
      id: `paste-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      kind: 'selection',
      label: '粘贴的选区',
      text,
    };
  }

  async browseFile(project: NovelProject): Promise<string | undefined> {
    const rel = await this.input({
      title: '引用文件',
      prompt: '输入工程内的相对路径（如 chapters/003.md）',
      validate: (v) => {
        const abs = project.pathOf(v.trim());
        if (!fs.existsSync(abs)) {
          return '文件不存在';
        }
        return undefined;
      },
    });
    return rel?.trim();
  }

  /**
   * 覆盖前审阅：网页上开段级 diff / 合并视图（五期 W11，`media/src/view/merge.ts`）。
   *
   * 调用方请求了合并（`opts.merge`，网关的覆盖审阅）：作者可以逐段「采用新版 / 保留原文」、
   * 在结果格里手改，交回来的是挑过的那一份。没请求的（角色卡、设定条目那几处）只读，
   * 只有采纳 / 放弃——它们收不下一份作者拼出来的文字。
   *
   * `name` 是调用方给的称呼，可能是角色卡、设定、大纲、细纲或正文——从前这里写死成
   * 「将更新角色卡」，覆盖大纲时也这么说。
   */
  async reviewReplace(
    name: string,
    currentText: string,
    proposedText: string,
    relPath?: string,
    opts?: ReviewOptions
  ): Promise<ReviewVerdict> {
    const { value } = await this.prompts.ask(
      {
        kind: 'merge',
        title: `对比「${name}」：现有 ↔ 新版`,
        message: relPath,
        current: currentText,
        proposed: proposedText,
        mergeable: !!opts?.merge,
      },
      opts?.landed
    );
    return parseMergeReply(value, !!opts?.merge);
  }

  async mergeTexts(title: string, before: string, after: string, opts?: MergeTextsOptions): Promise<ReviewVerdict> {
    const { value } = await this.prompts.ask({
      kind: 'merge',
      title,
      message: opts?.message,
      current: before,
      proposed: after,
      mergeable: true,
      sides: opts?.sides && { current: opts.sides.before, proposed: opts.sides.after },
      applyLabel: opts?.applyLabel,
      owner: opts?.owner,
    });
    return parseMergeReply(value, true);
  }

  /**
   * 点审稿报告上的引文（五期）：内置编辑器里打开那一章，再推一条 `editorReveal` 让它选中那一句。
   * 找不到那一句（正文改过）时只打开、返回 false。
   */
  async revealText(relPath: string, quote: string): Promise<boolean> {
    if (!this.root) {
      this.broadcastMsg({ type: 'editorError', path: relPath, message: '请先打开文件夹' });
      return false;
    }
    await this.openInEditor(relPath);
    let text = '';
    try {
      text = (await readFileForEditor(this.root, relPath)).text;
    } catch {
      return false;
    }
    if (!locateQuote(text, quote)) {
      return false;
    }
    this.broadcastMsg({ type: 'editorReveal', path: relPath, quote });
    return true;
  }

  // standalone 没有 openNativeSettings：前端已隐藏按钮，此处不提供。
}

/**
 * 合并视图的回答（协议 `prompt kind: 'merge'`）：`{"verdict":"apply"|"discard","merged"?}` 的 JSON。
 * 认不出、或者没回答（关掉了），当取消——宁可这一次不写。只读模式下交回来的 `merged` 不认。
 */
export function parseMergeReply(value: string | undefined, mergeable: boolean): ReviewVerdict {
  if (value === undefined) {
    return undefined;
  }
  let o: { verdict?: unknown; merged?: unknown };
  try {
    o = JSON.parse(value) as typeof o;
  } catch {
    return undefined;
  }
  if (o.verdict === 'discard') {
    return 'discard';
  }
  if (o.verdict !== 'apply') {
    return undefined;
  }
  return mergeable && typeof o.merged === 'string' ? { merged: o.merged } : 'apply';
}
