/**
 * 对话页编排：只支持「自由讨论（`discuss`）」和「单章正文生成（`write` / `continue` / `rewrite`）」。
 *
 * - 单次流式出稿 → 写后确定性体检 → 气泡里审阅/编辑 → 点「写入」经 `workspace/` 落盘；
 * - 不够长由作者手动点「接着写」追加；重写默认隔离旧稿；
 * - 完整保留 `@` 引用、思考深度、会话历史、Draft 落盘卡片与外部 MCP 工具流。
 */
import { basename } from 'node:path';
import type { ChatController } from './index';
import { getHost } from '../host';
import { finalizeChapter } from '../features/finalize';
import { acceptManuscript } from '../generation/accept';
import { Draft, generate } from '../generation/generate';
import { countWords } from '../model/fs';
import {
  ChatMode,
  CreationTarget,
  WRITE_MODE_LABEL,
  WriteMode,
  describeTarget,
  describeWriteLength,
  normalizeTarget,
  plotOfTarget,
} from '../model/pipeline';
import { parsePlotFileName } from '../model/plotFile';
import {
  Attachment,
  AttachmentKind,
  ChatSession,
  ChatTurn,
  deriveTitle,
  makeTurnId,
  nowIso,
} from '../model/session';
import { ChapterAction, SendPayload, SerializedArtifact } from '../protocol';
import { chapterOfPlotNo } from '../views/pipeline';
import { buildPlotPipelineView } from '../views/projectView';
import { buildWorkbench } from '../views/workbench';
import { askGate, cancelGates, GateVerdict } from './gate';
import { persist } from './persist';
import { serializeDigest, serializeSession, serializeTurn } from './serialize';

export async function send(
  c: ChatController,
  payload: SendPayload,
  opts: { allowEmpty?: boolean } = {}
): Promise<void> {
  if (c.busy) {
    c.toast('正在生成，请先停止。', 'error');
    return;
  }
  const mode: ChatMode = payload.mode === 'write' ? 'write' : 'discuss';
  const target = normalizeTarget(payload.target);
  if (mode === 'write' && target.kind !== 'manuscript') {
    c.toast('请先选择要写的章节。', 'error');
    return;
  }

  const text = (payload.text ?? '').trim();
  if (!text && mode === 'discuss' && !opts.allowEmpty) {
    c.toast('自由讨论需要先说点什么。', 'error');
    return;
  }

  applyTarget(c, target, payload.targetNo);

  const attachments: Attachment[] = (payload.attachments ?? []).map((a) => ({
    id: a.id,
    kind: a.kind as AttachmentKind,
    label: a.label,
    relPath: a.relPath,
    range: a.range,
    text: a.text,
  }));

  const command = mode === 'write' ? WRITE_MODE_LABEL[payload.writeMode ?? 'write'] : undefined;
  const userTurn: ChatTurn = {
    id: makeTurnId(),
    role: 'user',
    content: text,
    at: nowIso(),
    ...(command ? { command } : {}),
    ...(attachments.length > 0 ? { attachments } : {}),
  };

  if (c.current.turns.length === 0) {
    const titleSeed = text || (await describeTargetOf(c, target, payload.targetNo));
    c.current.title = deriveTitle(titleSeed);
  }
  c.current.turns.push(userTurn);
  c.post({ type: 'turn', turn: serializeTurn(userTurn) });

  await runTurn(c, {
    mode,
    target,
    targetNo: payload.targetNo,
    writeMode: payload.writeMode,
    ask: text,
    attachments,
    excludedIds: payload.excludedIds ?? [],
    history: c.current.turns.slice(0, -1),
  });
}

export async function retry(c: ChatController, turnId: string, payload: SendPayload): Promise<void> {
  if (c.busy) {
    c.toast('正在生成，请先停止。', 'error');
    return;
  }
  const idx = c.current.turns.findIndex((t) => t.id === turnId);
  if (idx < 0) {
    return;
  }
  const targetTurn = c.current.turns[idx];
  const userIdx = targetTurn.role === 'assistant' ? idx - 1 : idx;
  const userTurn = c.current.turns[userIdx];
  if (!userTurn || userTurn.role !== 'user') {
    return;
  }

  cancelGates(c);
  c.current.turns = c.current.turns.slice(0, userIdx + 1);
  c.post({ type: 'session', session: serializeSession(c.current) });

  const mode: ChatMode = payload.mode === 'write' ? 'write' : 'discuss';
  const target = normalizeTarget(payload.target ?? c.current.target);
  applyTarget(c, target, payload.targetNo);

  await runTurn(c, {
    mode,
    target,
    targetNo: payload.targetNo ?? c.current.targetNo ?? 1,
    writeMode: payload.writeMode,
    ask: userTurn.content,
    attachments: userTurn.attachments ?? [],
    excludedIds: payload.excludedIds ?? [],
    history: c.current.turns.slice(0, userIdx),
  });
}

export async function runTurn(
  c: ChatController,
  req: {
    mode: ChatMode;
    target: CreationTarget;
    targetNo: number;
    writeMode?: WriteMode;
    ask: string;
    attachments: Attachment[];
    excludedIds: string[];
    history: ChatTurn[];
  }
): Promise<void> {
  cancelGates(c);
  const assistantTurn: ChatTurn = {
    id: makeTurnId(),
    role: 'assistant',
    content: '',
    at: nowIso(),
  };
  c.current.turns.push(assistantTurn);
  c.post({ type: 'turn', turn: serializeTurn(assistantTurn) });

  const run = c.beginGeneration();
  if (!run) {
    c.toast('已有一个生成任务在进行中', 'info');
    return;
  }

  let finished = false;
  let errorMsg: string | undefined;
  let cancelled = false;

  try {
    const res = await generate(
      c.project,
      {
        mode: req.mode,
        target: req.target,
        targetNo: req.targetNo,
        writeMode: req.writeMode,
        ask: req.ask,
        attachments: req.attachments,
        excludedIds: req.excludedIds,
        history: req.history,
      },
      {
        onDelta: (delta) => {
          assistantTurn.content += delta;
          c.post({ type: 'delta', turnId: assistantTurn.id, text: delta });
        },
        onReasoning: (delta) => {
          assistantTurn.reasoning = (assistantTurn.reasoning ?? '') + delta;
          c.post({ type: 'reasoning', turnId: assistantTurn.id, text: delta });
        },
        onDone: (full) => {
          assistantTurn.content = full;
          finished = true;
        },
        onError: (msg) => {
          errorMsg = msg;
        },
        onCancelled: () => {
          cancelled = true;
        },
      },
      {
        signal: run.signal,
        thinking: c.current.thinking,
      }
    );

    if (res.built) {
      assistantTurn.context = serializeDigest(res.built);
      assistantTurn.contextMessages = res.built.messages;
      c.post({
        type: 'context',
        turnId: assistantTurn.id,
        digest: assistantTurn.context,
        fullContext: true,
      });
    }

    if (cancelled) {
      assistantTurn.interrupted = true;
      c.post({ type: 'cancelled', turnId: assistantTurn.id });
    } else if (errorMsg) {
      assistantTurn.error = errorMsg;
      c.post({ type: 'error', turnId: assistantTurn.id, message: errorMsg });
    } else if (finished && res.draft) {
      const draft = res.draft;
      c.drafts.put(draft, c.current.id);
      c.current.drafts = c.drafts.bySession(c.current.id);

      let art: SerializedArtifact | undefined;
      if (draft.mode === 'write') {
        art = await describeArtifactOf(c, draft.raw, draft);
        if (art) {
          assistantTurn.artifact = art;
        }
      }

      c.post({
        type: 'done',
        turnId: assistantTurn.id,
        content: assistantTurn.content,
        ...(art ? { artifact: art } : {}),
      });

      await persist(c);
      await c.pushSessions();

      // 写正文出稿后在输入框上方弹出落盘确认卡片（第 19 条）
      if (draft.mode === 'write' && art) {
        run.release();
        const r = await askArtifact(c, {
          turnId: assistantTurn.id,
          draft,
          art,
          raw: () => assistantTurn.content,
        });
        if (r.relPath) {
          assistantTurn.acceptedTo = r.relPath;
        } else if (r.verdict !== 'proceed') {
          art.declined = true;
        }
        await persist(c);
        c.post({ type: 'session', session: serializeSession(c.current) });
        return;
      }
    }
  } finally {
    run.release();
    await persist(c);
    await c.pushSessions();
  }
}

/** 为写正文草稿生成卡片展示摘要。 */
async function describeArtifactOf(
  c: ChatController,
  raw: string,
  draft: Draft
): Promise<SerializedArtifact | undefined> {
  if (draft.mode !== 'write' || !raw.trim()) {
    return undefined;
  }
  const where = await describeTargetOf(c, draft.target, c.current.targetNo);
  const append = draft.writeMode === 'continue';
  const hasContent = await targetHasContent(c, draft.target);
  const overwrites = !append && hasContent;
  return {
    where,
    summary: draft.summary ?? `正文 · ${countWords(raw)} 字`,
    overwrites,
    ...(append ? { append: true } : {}),
    ...(draft.notes?.length ? { notes: draft.notes } : {}),
    ...(draft.calls ? { calls: draft.calls } : {}),
    ...(draft.length ? { length: draft.length } : {}),
    ...(draft.replay ? { replay: draft.replay } : {}),
  };
}

export async function targetHasContent(c: ChatController, target: CreationTarget): Promise<boolean> {
  const plotRelPath = plotOfTarget(target);
  if (!plotRelPath) {
    return false;
  }
  const no = parsePlotFileName(basename(plotRelPath))?.no;
  if (no === undefined) {
    return false;
  }
  const chapter = chapterOfPlotNo(await c.project.listChapters(), no);
  return !!chapter && chapter.wordCount > 0;
}

/** 弹出落盘确认卡并写入正文（经 workspace/ 网关，守第 3 / 7 / 19 条），写完打开那一章。只有对话页自己的单章生成走这里。 */
async function askArtifact(
  c: ChatController,
  ask: {
    turnId: string;
    draft: Draft;
    art: SerializedArtifact;
    raw?: () => string;
  }
): Promise<{ verdict: GateVerdict; relPath?: string; message: string }> {
  const { art, draft } = ask;
  const what = art.overwrites ? '覆盖' : art.append ? '追加' : '写入';
  const verdict = await askGate(c, {
    turnId: ask.turnId,
    name: 'artifact',
    title: `把这段正文${what}到「${art.where}」`,
    detail: artifactDetail(art),
    skip: '不采纳',
    ...(art.replay
      ? {
          danger: `开头与上一章结尾大段重合，可能把上一章最后一场又演了一遍：\n「${clipQuote(art.replay)}」`,
          confirm: '确定仍要写入',
        }
      : {}),
  });
  if (verdict !== 'proceed') {
    return { verdict, message: '作者没有采纳这份正文，磁盘上什么都没变。' };
  }

  const edited = ask.raw?.();
  const raw = edited?.trim() ? edited : draft.raw;
  if (!raw.trim()) {
    c.toast('内容是空的。', 'error');
    return { verdict, message: '内容是空的，没有写入任何文件。' };
  }

  const result = await acceptManuscript(c.project, draft.target, raw, { writeMode: draft.writeMode });
  c.toast(result.message);
  if (result.skipped || !result.relPath) {
    return { verdict, message: result.message };
  }
  await getHost().openFile(result.relPath);
  await c.pushState();
  return { verdict, relPath: result.relPath, message: result.message };
}

function artifactDetail(art: SerializedArtifact): string {
  const lines = [art.summary];
  if (art.length) {
    lines.push(describeWriteLength(art.length, art.append));
  }
  if (art.overwrites) {
    lines.push('这一章已经有正文了，写入前会让你先对比一遍。');
  }
  for (const note of art.notes ?? []) {
    lines.push(`· ${note}`);
  }
  return lines.join('\n');
}

function clipQuote(text: string, max = 120): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max)}…` : one;
}

/** 章节工作台工具条上的按钮：写这一章 / 接着写 / 重写（隔离旧稿）/ 同步。 */
export async function chapterAction(c: ChatController, plotRelPath: string, action: ChapterAction): Promise<void> {
  if (action === 'finalize') {
    const no = parsePlotFileName(basename(plotRelPath))?.no;
    const chapters = await c.project.listChapters();
    const chapter = chapters.find((ch) => ch.relPath === plotRelPath) ?? (no !== undefined ? chapterOfPlotNo(chapters, no) : undefined);
    if (!chapter) {
      c.toast('这一章还没有正文，先写正文再同步。', 'info');
      return;
    }
    await finalizeChapter(c.project, chapter);
    await c.pushState();
    return;
  }
  // 它认完之后，目标里记的是细纲路径与章号：落盘按细纲路径找章，拿正文路径去找会报认不出。
  await selectPlot(c, plotRelPath);
  await send(
    c,
    {
      text: '',
      mode: 'write',
      writeMode: action,
      target: c.current.target,
      targetNo: c.current.targetNo ?? 1,
      attachments: [],
      excludedIds: [],
    },
    { allowEmpty: true }
  );
}

/**
 * 换会话的目标。`follow`：独立版对话栏「跟随编辑器」替作者发的——只换目标，不切页签（作者没点对话栏，
 * 切过去会替他把收起的对话栏打开、窄屏上把对话盖到正文上面）。
 */
export async function setTarget(c: ChatController, target: CreationTarget, opts: { follow?: boolean } = {}): Promise<void> {
  const normalized = normalizeTarget(target);
  const plotRelPath = plotOfTarget(normalized);
  const no = plotRelPath ? parsePlotFileName(basename(plotRelPath))?.no : undefined;
  c.current.target = normalized;
  if (no !== undefined) {
    c.current.targetNo = no;
  }
  if (!opts.follow) {
    c.tab = 'chat';
    c.post({ type: 'tab', tab: 'chat' });
  }
  c.post({ type: 'session', session: serializeSession(c.current) });
  // 用户主动切目标：强制旁路签名去重，哪怕流水线内容恰好与上次推送的一样也要推一份。
  await pushPipeline(c, { force: true });
  await persist(c);
}

/** 把会话的目标换成这一章（细纲或正文路径都认）。`follow` 同 {@link setTarget}。 */
export async function selectPlot(c: ChatController, plotRelPath: string, opts: { follow?: boolean } = {}): Promise<void> {
  const chapters = await c.project.listChapters();
  const direct = chapters.find((ch) => ch.relPath === plotRelPath);
  const resolvedPlot = direct
    ? await c.project.plotOfChapter(direct)
    : await c.project.resolvePlot(plotRelPath);
  const finalPlotRel = resolvedPlot?.relPath ?? (direct ? c.project.plotPathForChapter(direct.relPath) : plotRelPath);
  const no = resolvedPlot?.no ?? direct?.order ?? parsePlotFileName(basename(finalPlotRel))?.no;

  c.current.target = { kind: 'manuscript', plotRelPath: finalPlotRel };
  if (no !== undefined) {
    c.current.targetNo = no;
  }
  if (!opts.follow) {
    c.tab = 'chat';
    c.post({ type: 'tab', tab: 'chat' });
  }
  c.post({ type: 'session', session: serializeSession(c.current) });
  // 用户主动切章：强制旁路签名去重。
  await pushPipeline(c, { force: true });
  await persist(c);
}

export async function retargetPlot(c: ChatController, oldRel: string, newRel: string): Promise<void> {
  if (c.current.target.kind === 'manuscript' && c.current.target.plotRelPath === oldRel) {
    c.current.target = { kind: 'manuscript', plotRelPath: newRel };
    const no = parsePlotFileName(basename(newRel))?.no;
    if (no !== undefined) {
      c.current.targetNo = no;
    }
    c.post({ type: 'session', session: serializeSession(c.current) });
    // 改名跟着目标走：路径变了，强制推一份，不依赖签名碰巧不同。
    await pushPipeline(c, { force: true });
    await persist(c);
  }
}

function applyTarget(c: ChatController, target: CreationTarget, targetNo?: number): void {
  c.current.target = target;
  const plotRelPath = plotOfTarget(target);
  const no = plotRelPath ? parsePlotFileName(basename(plotRelPath))?.no : undefined;
  if (no !== undefined) {
    c.current.targetNo = no;
  } else if (targetNo !== undefined) {
    c.current.targetNo = targetNo;
  }
}

export async function describeCurrentTarget(c: ChatController): Promise<string> {
  return describeTargetOf(c, c.current.target, c.current.targetNo);
}

export async function describeTargetOf(
  c: ChatController,
  target: CreationTarget,
  fallbackNo?: number
): Promise<string> {
  if (target.kind === 'book') {
    return describeTarget(target);
  }
  const plot = await c.project.resolvePlot(target.plotRelPath);
  const no = plot?.no ?? parsePlotFileName(basename(target.plotRelPath))?.no ?? fallbackNo;
  const chapter = no !== undefined ? chapterOfPlotNo(await c.project.listChapters(), no) : undefined;
  return describeTarget(target, { no, title: plot?.title || chapter?.title });
}

/**
 * 推一份当前目标的流水线视图。`pushState()` 每次存盘/`fs.watch` 都会自动调一次，
 * 按签名去重；用户主动切章、切目标等场景传 `force: true` 旁路，绝不能被去重吞掉。
 */
export async function pushPipeline(c: ChatController, opts: { force?: boolean } = {}): Promise<void> {
  const target = c.current.target;
  const workbench = await buildWorkbench(c.project, target);
  const plotRelPath = plotOfTarget(target);
  if (!plotRelPath) {
    const sig = JSON.stringify({ workbench });
    if (!opts.force && sig === c.pipelineSig) {
      return;
    }
    c.pipelineSig = sig;
    c.post({ type: 'pipeline', workbench });
    return;
  }
  const pipeline = await buildPlotPipelineView(c.project, plotRelPath);
  const sig = JSON.stringify({ pipeline, workbench });
  if (!opts.force && sig === c.pipelineSig) {
    return;
  }
  c.pipelineSig = sig;
  c.post({ type: 'pipeline', pipeline, workbench });
}

export async function restoreTarget(c: ChatController, session: ChatSession): Promise<void> {
  if (session.target.kind !== 'manuscript') {
    return;
  }
  const plot = await c.project.resolvePlot(session.target.plotRelPath);
  if (plot && plot.relPath !== session.target.plotRelPath) {
    session.target = { kind: 'manuscript', plotRelPath: plot.relPath };
    session.targetNo = plot.no;
  }
}
