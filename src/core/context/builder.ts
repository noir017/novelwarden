/**
 * 上下文装配器：算预算 → 按配方跑层 → 拼成 messages。
 *
 * Wave 3 只有两套配方：`write`（写正文，重写默认隔离旧稿）与 `discuss`（自由讨论）。
 */
import { ChatMessage } from '../llm/provider';
import { contextLimitsOf, normalizeContextDetail } from '../model/contextDetail';
import { NovelProject } from '../model/project';
import { NovelConfig } from '../model/types';
import { STORY_TIME_LABEL } from '../model/timelineFile';
import { estimateTokens } from './tokenizer';
import { LAYERS, resolveFocus, type Assembly } from './layers';
import { promptFactsOf } from './layers/dialog';
import { PromptFacts, askHeading, buildOutputContract } from './prompts';
import { recipeFor } from './recipes';
import { BuildRequest, BuiltContext, ContextItem, ItemKind } from './types';

export * from './types';

const SAFETY_MARGIN = 512;

export async function buildContext(
  project: NovelProject,
  request: BuildRequest,
  config: NovelConfig
): Promise<BuiltContext> {
  const excluded = new Set(request.excludedIds ?? []);
  const items: ContextItem[] = [];

  const hardLimit = Math.min(
    config.contextWindow,
    request.providerMaxInputTokens ?? Number.POSITIVE_INFINITY
  );
  const budget = Math.max(1000, hardLimit - config.maxOutputTokens - SAFETY_MARGIN);
  const budgetClampedByProvider =
    request.providerMaxInputTokens !== undefined && request.providerMaxInputTokens < config.contextWindow;

  const recipe = recipeFor(request.mode);
  const detail = normalizeContextDetail(config.contextDetail);
  const limits = contextLimitsOf(config);
  // 角色卡只读这一遍：characters、evidence 两层与「本章不出场」兜底（dialog.ts）共用；两套配方都有 characters 层。
  const [focus, book, cards] = await Promise.all([
    resolveFocus(project, request, recipe, limits),
    project.readBookConfig(),
    project.listCharacters(),
  ]);

  const assembly: Assembly = {
    project,
    request,
    config,
    detail,
    limits,
    focus,
    book,
    cards,
    budget,
    remaining: budget,
    items,
    excluded,

    admit(item, opts = {}) {
      if (excluded.has(item.id)) {
        const rejected: ContextItem = { ...item, text: '', tokens: 0, status: 'excluded', note: '已被手动排除' };
        items.push(rejected);
        return rejected;
      }
      const tokens = estimateTokens(item.text);
      if (!opts.force && tokens > assembly.remaining) {
        const dropped: ContextItem = {
          ...item,
          text: '',
          tokens: 0,
          status: 'dropped',
          note: `预算不足（需 ${tokens} token，剩 ${Math.max(0, assembly.remaining)}）`,
        };
        items.push(dropped);
        return dropped;
      }
      assembly.remaining -= tokens;
      const included: ContextItem = { ...item, tokens, status: 'included' };
      items.push(included);
      return included;
    },

    accept(item, tokens) {
      assembly.remaining -= tokens;
      items.push({ ...item, tokens });
    },

    reject(item, status, note) {
      items.push({ ...item, text: '', tokens: 0, status, note });
    },

    scratch: { evidence: new Map<number, ContextItem>() },
  };

  for (const spec of recipe) {
    await LAYERS[spec.layer](assembly, spec);
  }

  const messages = assembleMessages(items, request, promptFactsOf(assembly));
  const usedTokens = items.reduce((sum, i) => sum + i.tokens, 0);

  return { messages, items, usedTokens, budget, budgetClampedByProvider, detail };
}

function assembleMessages(
  items: ContextItem[],
  request: BuildRequest,
  facts: PromptFacts
): ChatMessage[] {
  const live = items.filter((i) => (i.status === 'included' || i.status === 'degraded') && i.text.trim());
  const pick = (kind: ItemKind): ContextItem[] => live.filter((i) => i.kind === kind);
  const join = (list: ContextItem[]): string => list.map((i) => i.text.trim()).join('\n\n');

  const writing = request.mode === 'write';
  const messages: ChatMessage[] = [];
  const system = pick('system')[0];
  if (system) {
    messages.push({ role: 'system', content: system.text });
  }

  const historyById = new Map((request.history ?? []).map((t) => [`history:${t.id}`, t]));
  for (const item of pick('history')) {
    const turn = historyById.get(item.id);
    if (turn) {
      messages.push({ role: turn.role, content: item.text });
    }
  }

  const sections: string[] = [];
  const section = (heading: string, list: ContextItem[]): void => {
    if (list.length > 0) {
      sections.push(`${heading}\n\n${join(list)}`);
    }
  };

  section('# 文风指南（务必贴合）', pick('style'));
  section('# 全局要求（每一章都要遵守）', pick('guidance'));
  section('# 故事架构', pick('setting'));
  section('# 全文大纲', pick('globalSummary'));
  section('# 相关角色设定', pick('character'));

  const loreItems = pick('lore');
  const loreLines = loreItems.filter((i) => i.text.trimStart().startsWith('- '));
  const loreFull = loreItems.filter((i) => !loreLines.includes(i));
  if (loreItems.length > 0) {
    const parts = [
      join(loreFull),
      loreLines.length > 0
        ? `其余相关设定（只列一句话；提到它们时沿用这些名字）：\n${loreLines.map((i) => i.text.trim()).join('\n')}`
        : '',
    ].filter(Boolean);
    sections.push(`# 相关世界观设定\n\n${parts.join('\n\n')}`);
  }

  section('# 前几章细纲（前情，不要在本章重演；标「计划」的还没定稿，不一定是正文写成的样子）', pick('plotSummary'));
  section(
    '# 定稿原文片段（前情以这些原文为准；细纲、人物处境与它有出入时信原文）',
    pick('evidence').slice().sort(byNoAsc)
  );

  const storyTime = pick('thread').filter((i) => i.label === STORY_TIME_LABEL);
  if (storyTime.length > 0) {
    sections.push(`# 故事时间（日期由前文推算，照着接，不要和前面打架）\n\n${storyTime.map((i) => i.text.trim()).join('\n')}`);
  }
  const threadLines = pick('thread').filter((i) => i.label !== STORY_TIME_LABEL);
  if (threadLines.length > 0) {
    sections.push(
      `# 进行中的叙事线（只作提醒：以本章细纲为准，细纲没写到的线不要硬塞；没到回收章的伏笔不许提前揭开）\n\n${threadLines.map((i) => i.text.trim()).join('\n')}`
    );
  }

  const fullText = pick('manuscriptFull').slice().sort(byNoAsc);
  section('# 前文正文', fullText);

  const prevTail = pick('prevTail')[0];
  if (prevTail) {
    sections.push(
      writing
        ? `# 上一章结尾原文（只作边界，不可重演）\n\n这是上一章已经写完的结尾。本章从它的最终状态之后无缝接下去，不要重写、摘要或回放这一段。\n\n${prevTail.text}`
        : `# 上一章结尾原文\n\n${prevTail.text}`
    );
  } else if (writing && fullText.length > 0 && items.some((i) => i.kind === 'prevTail' && i.status === 'dropped')) {
    const last = fullText[fullText.length - 1];
    sections.push(
      `你要从上面「${last.label.replace(' · 正文', '')}」结尾的最终状态之后无缝接下去，不要重演它的结尾。`
    );
  }

  section('# 细纲', pick('plot'));
  section(
    '# 后续章节预告（仅供了解后续剧情发力点，绝对不要在本章提前写出这些内容）',
    pick('boundary')
  );
  section('# 本章已写正文（末尾，你要从这里接着写）', pick('chapterSoFar'));
  section('# 我引用的内容（请针对这些内容作答）', pick('attachment'));

  const askText = pick('ask')[0]?.text ?? request.ask;
  const requirements: string[] = [
    `${askHeading(request.mode, facts)}\n\n${askText.trim() || '（没有额外要求，按上面的设定与契约来。）'}`,
  ];
  if (request.extraInstruction?.trim()) {
    requirements.push(`额外要求：${request.extraInstruction.trim()}`);
  }
  sections.push(requirements.join('\n\n'));
  sections.push(buildOutputContract(request.mode, facts));

  messages.push({ role: 'user', content: sections.join('\n\n---\n\n') });
  return messages;
}

function byNoAsc(a: ContextItem, b: ContextItem): number {
  return noOf(a) - noOf(b);
}

function noOf(item: ContextItem): number {
  const m = /:(\d+)$/.exec(item.id);
  return m ? Number(m[1]) : 0;
}
