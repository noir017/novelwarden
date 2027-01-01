import { notYetFor } from '../../model/manuscriptCheck';
import type { Plot } from '../../model/plotFile';
import { isBuiltinAgentTurn } from '../../model/session';
import { PromptFacts, buildSystemPrompt } from '../prompts';
import { takeHead, takeTail } from '../tokenizer';
import { ContextItem, isProseMode } from '../types';
import type { Assembly, LayerFn } from './assembly';
import { PLOT_AHEAD } from './focus';
import { describeBaseThrough, describeSliceCut, rawFileDoc, renderSliceBody, sanitizeSliceHead } from '../../model/slice';
import { ATTACHMENT_NOTE, LORE_HIDDEN_DROPPED_NOTE, resolveAttachment } from './render';
import { sliceOf } from './select';

/**
 * 这一次装配交给提示词的事实。系统提示（这里）与输出契约（builder.ts）必须拿同一份，
 * 不然一个说「写第 6–10 章」，另一个说「写这一章」。
 */
export function promptFactsOf(a: Pick<Assembly, 'request' | 'book' | 'focus' | 'cards'>): PromptFacts {
  const r = a.request;
  const plot = a.focus.plot;
  const drafting = r.mode === 'write';
  return {
    target: r.target,
    targetWords: r.targetWords,
    book: a.book,
    no: Number.isFinite(a.focus.no) ? a.focus.no : undefined,
    plot: plot ? { keyEvents: plot.sections.关键事件 } : undefined,
    ask: r.ask,
    writeMode: r.writeMode,
    written: r.writeMode === 'continue' ? a.focus.chapter?.wordCount : undefined,
    // 「本章不出场」（五期补遗 §1.2）：生成层交过来的那一份优先（与写完查的同源）；没给就按 focus 现算。
    ...(drafting
      ? {
          ...(r.banned?.length ? { banned: r.banned } : {}),
          notYet:
            r.notYet ??
            notYetFor(
              plot,
              Number.isFinite(a.focus.no) ? a.focus.no : undefined,
              [...a.focus.previous, ...a.focus.aheadPlots].map((c) => c.plot).filter((p): p is Plot => !!p),
              a.cards,
              PLOT_AHEAD
            ),
        }
      : {}),
  };
}

/** 历史里单条消息的上限，超出取结尾（越靠后越相关）。 */
const HISTORY_TURN_CAP_RATIO = 0.12;

export const system: LayerFn = async (a, spec) => {
  a.admit(
    {
      id: 'system',
      kind: 'system',
      priority: spec.priority,
      label: a.request.mode === 'write' ? '系统提示 · 正文执笔' : '系统提示 · 自由讨论',
      text: buildSystemPrompt(a.request.mode, a.config, promptFactsOf(a)),
    },
    { force: spec.force }
  );
};

export const ask: LayerFn = async (a, spec) => {
  const label = a.request.mode === 'write' ? '这一章的补充要求' : '我的要求';
  a.admit(
    {
      id: 'ask',
      kind: 'ask',
      priority: spec.priority,
      label,
      text: a.request.ask.trim(),
    },
    { force: spec.force }
  );
};

export const attachments: LayerFn = async (a, spec) => {
  const attachmentCap = Math.floor(a.budget * (spec.cap ?? 1));
  // 正文阶段作者 @ 引用一条设定或一张角色卡：同 lore 层、`characters` 层，按章切片（第 N 章之前的变化、挂的伏笔收过的暗设），
  // 明细里注一句没带的。别的阶段、别的种类照旧整份带。正文阶段看 {@link isProseMode}。
  const manuscript = isProseMode(a.request.mode);
  for (const att of a.request.attachments ?? []) {
    const id = `attachment:${att.id}`;
    const base = {
      id,
      kind: 'attachment' as const,
      priority: spec.priority,
      label: att.label,
      source: att.relPath,
    };
    if (a.excluded.has(id)) {
      a.admit({ ...base, text: '' });
      continue;
    }
    let body = await resolveAttachment(a.project, att);
    if (!body.trim()) {
      a.reject({ ...base, text: '' }, 'dropped', '内容为空或文件已不存在');
      continue;
    }
    let hiddenNote = '';
    if (manuscript && (att.kind === 'lore' || att.kind === 'character')) {
      // 按章切（model/slice.ts）：第 N 章之前的变化、揭开过的暗设才带；暗设空着（「（待补充）」、角色图谱写的「无」）时不注。
      const { head, doc } = rawFileDoc(body);
      const slice = await sliceOf(a, doc);
      const safeHead = sanitizeSliceHead(head, slice, a.focus.no);
      const warning = describeBaseThrough(slice, a.focus.no);
      body = [safeHead, renderSliceBody(slice), warning].filter(Boolean).join('\n\n');
      const cut = describeSliceCut(slice, a.focus.no, { hidden: false });
      hiddenNote = [
        warning ? `；${warning.replace(/^⚠ /u, '')}` : '',
        cut ? `；按章切片没带：${cut}` : '',
        slice.hidden.length > 0 ? `；${LORE_HIDDEN_DROPPED_NOTE}` : '',
      ].join('');
    }

    const raw = `【引用 · ${att.label}】\n${body}`;
    const rawTokens = a.measure(raw);
    const cap = Math.min(attachmentCap, Math.max(0, a.remaining));
    if (rawTokens <= cap) {
      a.accept({ ...base, text: raw, status: 'included', note: `${ATTACHMENT_NOTE[att.kind]}${hiddenNote}` }, rawTokens);
      continue;
    }
    if (cap < 200) {
      a.reject(
        { ...base, text: '' },
        'dropped',
        `预算不足（需 ${rawTokens} token，剩 ${Math.max(0, a.remaining)}）`
      );
      continue;
    }
    const clipped = `【引用 · ${att.label}】\n${takeHead(body, cap - 40)}`;
    const clippedTokens = a.measure(clipped);
    a.accept(
      {
        ...base,
        text: clipped,
        status: 'degraded',
        note: `原文需 ${rawTokens} token，已截断至 ${clippedTokens}${hiddenNote}`,
      },
      clippedTokens
    );
  }
};

/**
 * 历史对话。
 *
 * **已经写入的那一轮不再带**（五期补遗 §1.4）：同一个会话跟着主按钮一路走，配置、前提、角色图谱、
 * 大纲、细纲、前几章正文都留在历史里，写第 3 章时又整份装一遍。它们早就落盘了，专门的层按磁盘带
 * （设定、大纲切片、本章细纲、上一章结尾、前文全文、证据），而作者落盘之后可能手改过——历史里的
 * 还是改之前那一版。发起那一轮的命令（用户轮，带 `command`）一起跳过：要求已经落在产物里了。
 * 讨论（没有 `command`）与没写入的产物（作者点了不采纳，那份只在历史里有）照旧带。
 *
 * **已经移除的内置 agent 跑的那几轮也不带**，交给它的那句指令一起跳过：它说的是「我先读第 3 章」
 * 这类调度过程，不是与作者的讨论，混进来模型会以为自己刚才在读文件、调工具。跳过的都记在
 * 明细里（第 2 条）。
 */
export const history: LayerFn = async (a, spec) => {
  const turns = a.request.history ?? [];
  if (turns.length === 0) {
    return;
  }
  // 配方没写封顶就按上下文详细度那一级（缺省 0.3）；落定细纲在配方上写死 0.6。
  const historyCap = Math.floor(a.budget * (spec.cap ?? a.limits.historyCap));
  const turnCap = Math.floor(a.budget * HISTORY_TURN_CAP_RATIO);
  let historyRemaining = Math.min(historyCap, Math.max(0, a.remaining));

  // 已写入的那一轮 → 落点；发起它的命令轮 → 同一个落点。
  const landed = new Map<string, string>();
  turns.forEach((turn, i) => {
    if (turn.role === 'assistant' && turn.acceptedTo) {
      landed.set(turn.id, turn.acceptedTo);
      const asked = turns[i - 1];
      if (asked && asked.role === 'user' && asked.command) {
        landed.set(asked.id, turn.acceptedTo);
      }
    }
  });

  // 内置 agent 跑的那一轮 → 不带；交给它的那句指令（紧挨在前面、没有 `command` 的用户轮）一起不带。
  const byAgent = new Map<string, string>();
  turns.forEach((turn, i) => {
    if (isBuiltinAgentTurn(turn)) {
      byAgent.set(turn.id, '已经移除的内置 agent 跑的一轮，只留着回看，不随历史带');
      const asked = turns[i - 1];
      if (asked && asked.role === 'user' && !asked.command) {
        byAgent.set(asked.id, '这一句是交给已经移除的内置 agent 的指令，不随历史带');
      }
    }
  });

  const kept: ContextItem[] = [];
  const skipped: ContextItem[] = [];
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    const id = `history:${turn.id}`;
    const base = {
      id,
      kind: 'history' as const,
      priority: spec.priority,
      label: `${turn.role === 'user' ? '我' : '模型'} · 第 ${i + 1} 轮`,
    };

    const agentNote = a.excluded.has(id) ? undefined : byAgent.get(turn.id);
    if (agentNote) {
      skipped.push({ ...base, text: '', tokens: 0, status: 'dropped', note: agentNote });
      continue;
    }
    if (a.excluded.has(id) || !turn.content.trim()) {
      skipped.push({
        ...base,
        text: '',
        tokens: 0,
        status: a.excluded.has(id) ? 'excluded' : 'dropped',
        note: a.excluded.has(id) ? '已被手动排除' : '空消息',
      });
      continue;
    }
    const to = landed.get(turn.id);
    if (to) {
      skipped.push({
        ...base,
        text: '',
        tokens: 0,
        status: 'dropped',
        note:
          turn.role === 'assistant'
            ? `已写入「${to}」，以磁盘上那一份为准，不再随历史带`
            : `这一轮的产物已写入「${to}」，要求已经落在产物里`,
      });
      continue;
    }

    const content = takeTail(turn.content, turnCap);
    const tokens = a.measure(content);
    if (tokens > historyRemaining) {
      skipped.push({
        ...base,
        text: '',
        tokens: 0,
        status: 'dropped',
        note: '历史对话预算已满，更早的轮次不再注入',
      });
      continue;
    }
    historyRemaining -= tokens;
    a.remaining -= tokens;
    kept.push({
      ...base,
      text: content,
      tokens,
      status: content.length < turn.content.length ? 'degraded' : 'included',
      note: content.length < turn.content.length ? '过长，仅注入结尾部分' : undefined,
    });
  }
  a.items.push(...kept.reverse(), ...skipped.reverse());
};
