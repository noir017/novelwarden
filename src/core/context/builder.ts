/**
 * 上下文装配器：算预算 → 按配方跑层 → 拼成 messages。
 *
 * 三套配方（`recipes.ts`）：`write`（写正文，重写默认隔离旧稿）与 `discuss`（自由讨论）逐层扣预算、拼消息；
 * `brief`（外部 agent 的写前简报）按字数公平装箱（`pack.ts`），只产出条目，不拼消息——渲染在 `tools/novel/brief.ts`。
 */
import { ChatMessage } from '../llm/provider';
import { contextLimitsOf, normalizeContextDetail } from '../model/contextDetail';
import { NovelProject } from '../model/project';
import { STORY_TIME_LABEL } from '../model/timelineFile';
import { estimateTokens } from './tokenizer';
import { LAYERS, resolveFocus, type Assembly } from './layers';
import { promptFactsOf } from './layers/dialog';
import { defineBlocks, packItems } from './pack';
import { PromptFacts, askHeading, buildOutputContract } from './prompts';
import { recipeFor } from './recipes';
import { BuildRequest, BuiltContext, ContextConfig, ContextItem, ItemKind } from './types';

export * from './types';

const SAFETY_MARGIN = 512;

const byLength = (text: string): number => text.length;

export async function buildContext(
  project: NovelProject,
  request: BuildRequest,
  config: ContextConfig
): Promise<BuiltContext> {
  const excluded = new Set(request.excludedIds ?? []);
  const items: ContextItem[] = [];

  // 按字数计（`brief`）：确定，不随 token 计数器变，也不看模型窗口。
  const byChars = request.charBudget !== undefined;
  const measure = byChars ? byLength : estimateTokens;
  const hardLimit = Math.min(
    config.contextWindow,
    request.providerMaxInputTokens ?? Number.POSITIVE_INFINITY
  );
  const budget = byChars
    ? Math.max(0, Math.floor(request.charBudget!))
    : Math.max(1000, hardLimit - config.maxOutputTokens - SAFETY_MARGIN);
  const budgetClampedByProvider =
    !byChars && request.providerMaxInputTokens !== undefined && request.providerMaxInputTokens < config.contextWindow;

  const recipe = recipeFor(request.mode);
  // 配方定了档位（`brief`）就不看作者在界面上选的那一档；配方的固定单项在下，调用方的单项覆盖在上。
  const detail = normalizeContextDetail(recipe.detail ?? config.contextDetail);
  const limits = contextLimitsOf({
    contextDetail: detail,
    contextOverrides: recipe.limits ? { ...recipe.limits, ...config.contextOverrides } : config.contextOverrides,
  });
  // 角色卡只读这一遍：挑人、evidence 层与「本章不出场」名单共用；每套配方都有 characters 层。
  const [focus, book, cards] = await Promise.all([
    resolveFocus(project, request, recipe.layers, limits),
    project.readBookConfig(),
    project.listCharacters(),
  ]);
  const shared = new Map<string, Promise<unknown>>();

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
    fair: !!recipe.fair,
    remaining: budget,
    items,
    excluded,
    measure,

    admit(item, opts = {}) {
      if (excluded.has(item.id)) {
        const rejected: ContextItem = { ...item, text: '', tokens: 0, status: 'excluded', note: '已被手动排除' };
        items.push(rejected);
        return rejected;
      }
      const tokens = measure(item.text);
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

    offer(item) {
      const best = item.variants[0];
      const base: ContextItem = { ...item, text: best?.text ?? '', tokens: 0, status: 'included' };
      if (excluded.has(item.id)) {
        const rejected: ContextItem = { ...base, text: '', status: 'excluded', note: '已被手动排除' };
        items.push(rejected);
        return rejected;
      }
      if (assembly.fair) {
        // 先登记，装完由 pack.ts 统一挑档。
        items.push(base);
        return base;
      }
      for (const v of item.variants) {
        const tokens = measure(v.text);
        if (tokens <= assembly.remaining) {
          assembly.remaining -= tokens;
          const kept: ContextItem = { ...base, text: v.text, tokens, level: v.level, status: v.level === best.level ? 'included' : 'degraded' };
          items.push(kept);
          return kept;
        }
      }
      const dropped: ContextItem = { ...base, text: '', status: 'dropped', note: [item.note, '预算不足'].filter(Boolean).join('；') };
      items.push(dropped);
      return dropped;
    },

    share<T>(key: string, make: () => Promise<T>): Promise<T> {
      if (!shared.has(key)) {
        shared.set(key, make());
      }
      return shared.get(key) as Promise<T>;
    },

    scratch: { evidence: new Map<number, ContextItem>(), plotPrev: new Map<number, ContextItem>() },
  };

  const only = request.onlyLayers ? new Set(request.onlyLayers) : undefined;
  for (const spec of recipe.layers) {
    const start = items.length;
    const saved = assembly.remaining;
    // 独立预算槽：这一层另给一份，用完不动主预算。
    if (spec.ownBudget !== undefined) {
      assembly.remaining = spec.ownBudget;
    }
    await LAYERS[spec.layer](assembly, spec);
    const skipped = !!only && !only.has(spec.layer);
    if (spec.ownBudget !== undefined || skipped) {
      assembly.remaining = saved;
    }
    for (let i = start; i < items.length; i++) {
      items[i].layer = spec.layer;
      // 没要的层照常取数（调用方要知道有哪些对象没装），条目记为 excluded、不占预算。
      if (skipped) {
        items[i] = { ...items[i], text: '', tokens: 0, status: 'excluded', note: '这一次没要这一层' };
      }
    }
  }

  const blocks = recipe.fair ? packItems(items, defineBlocks(recipe.layers), assembly.remaining, measure) : undefined;
  const messages = request.mode === 'brief' ? [] : assembleMessages(items, request, promptFactsOf(assembly));
  const usedTokens = items.reduce((sum, i) => sum + i.tokens, 0);

  return {
    messages,
    items,
    usedTokens,
    budget,
    budgetClampedByProvider,
    detail,
    ...(blocks ? { blocks } : {}),
    ...(byChars ? { measuredBy: 'chars' as const } : {}),
  };
}

/**
 * 公平装箱的结果按另一个预算重排（纯函数、不读盘）：同一份候选，分到的预算不同挑的档不同。`brief` 的「相关对象」与「省略」
 * 长度取决于丢了什么，要逐轮加大留位重排。不是公平装箱的原样返回。
 */
export function repackContext(built: BuiltContext, budget: number): BuiltContext {
  if (!built.blocks) {
    return built;
  }
  const measure = built.measuredBy === 'chars' ? byLength : estimateTokens;
  const items = built.items.map((i) => ({ ...i }));
  const blocks = packItems(items, built.blocks, budget, measure);
  // 不在块里的（独立预算槽、没交候选的）原样保留它们的账。
  const usedTokens = items.reduce((sum, i) => sum + i.tokens, 0);
  return { ...built, items, blocks, budget, usedTokens };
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
  // 全文大纲按段装（近的先占预算），给模型看时按章号从早到晚排；旧版那一段（没有区间头）排最前。
  section('# 全文大纲（只含本章之前已完结的阶段）', pick('globalSummary').slice().sort(byNoAsc));
  section('# 前情梗概（更早的章，一章一行，没进全文大纲的部分）', pick('recap'));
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
