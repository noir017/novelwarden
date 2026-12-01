/**
 * 产物解析：模型的一坨输出 → 可以采纳落盘的结构化产物。
 *
 * ## 为什么要单独一层
 *
 * `generate` / `settle` 两个能力产出的是**要写进文件的东西**，不是聊天气泡。
 * 写进文件就意味着解析失败＝这一次生成白花钱，而且用户看着一段像模像样的回答
 * 却等不来那张「写入吗」的卡片，只会以为是插件坏了。
 *
 * 所以沿用定稿那一套**三层降级**（summarize.ts 的 parseSummaryResponse）：
 *
 * 1. **JSON**——提示词要求的形状。字段缺失、类型不对、数组/字符串混用逐个兜住，
 *    不整体作废。
 * 2. **Markdown 小节**——模型忽略 JSON 要求、改用 `## 关键事件` 时走这条。
 *    作者手改过的产物重新解析时也走这条。
 * 3. **全文塞进主字段**——信息密度低，但比让这次生成彻底作废强。
 *
 * ## 解析不落盘
 *
 * 这里只把文本变成对象，**一个字都不写磁盘**。落盘在 `generation/accept.ts`，
 * 且必须由用户在那张权限卡片上点了「写入」才发生（AGENTS.md 第 3 / 19 条：
 * 不静默覆盖、产物落盘前必须过一遍人）。分开还有一个好处：产出先摊在气泡里
 * 给他看，他改两个字再点写入。
 *
 * ## 多步生成交来的是规范化结果
 *
 * 小说配置、角色图谱、设定清单、细纲批次由生成链（generation/structured.ts）分几次调用拼出来，
 * 交到气泡里的是**将要落盘的样子**：配置是 `config.md` 全文、角色图谱、设定清单与细纲批次是
 * 规范化的 JSON。这里认那几种形状，也认模型第一次调用的原样输出（agent 那条路、
 * 老会话），并照旧三层降级。合同本身在 features/blueprint.ts、roster.ts、loreList.ts、novelConfig.ts。
 */
import { normalizeGender } from '../model/gender';
import { hasContent, parseMarkdown, pickSections } from '../model/markdown';
import { PLOT_SECTION_KEYS, PlotSections, emptyPlotSections } from '../model/plotFile';
import { LORE_BODY_KEYS, LoreLine, loreLinesFromJson, normalizeLoreName, splitLoreHidden } from '../model/loreFile';
import { PlanEntry, decodePlanEntries } from '../model/threadFile';
import {
  BookConfig,
  NARRATIVE_POVS,
  NarrativePov,
  PLOT_STRUCTURES,
  PlotStructure,
  SETTING_SECTION_KEYS,
  SettingFileDoc,
  parseBookConfig,
} from '../model/settingFile';
import { CHARACTER_SECTION_KEYS, CharacterSections } from '../model/types';
import { CreationAction, CreationTarget, SettingDoc } from '../model/pipeline';
import { BlueprintItem, decodeBlueprints, keyEventList } from './blueprint';
import { LoreDraft, parseLoreExpansion } from './loreExpand';
import { parseLoreSettle } from './loreSettle';
import { LoreListEntry, parseLoreList } from './loreList';
import { STYLE_DRAFT_HEADING, decodeNovelConfig } from './novelConfig';
import { extractJsonObject, stripCodeFence } from './parse';
import type { RosterEntry } from './roster';
import { toSectionText } from './summarize';

export type { RosterEntry, LoreListEntry, LoreDraft };

// ---------------------------------------------------------------- 产物形状

/** 配置的 frontmatter 字段。产物给了就用产物的，没给就沿用磁盘那份。 */
export type ConfigFields = Partial<
  Pick<
    BookConfig,
    | 'genre'
    | 'subGenre'
    | 'audience'
    | 'structure'
    | 'pov'
    | 'totalChapters'
    | 'wordsPerChapter'
    | 'paragraphStyle'
    | 'breakOnPeriod'
  >
>;

/** 一章细纲：七节，外加文件名要用的标题与目标字数。出场的人就写在「出场人物」一节里。 */
export interface PlotFields {
  sections: PlotSections;
  title?: string;
  targetWords?: number;
  /** 「设定」一节（计划用到、要引入的设定）。没带就沿用磁盘那份（handlers/plot.ts）。 */
  lore?: LoreLine[];
  /**
   * 「设定」一节里 `isNew` 的那几行（本章首次引入、后面还会用到的新设定）：采纳单章细纲时建空条目（完善设定 §3，
   * 同批量拆细纲的 `createPlannedLore`）。不写进细纲文件——那里只有 `lore`。
   */
  newLore?: LoreLine[];
  /**
   * 这一章在叙事线上的计划（细纲合同的 `threads`，叙事线二期）：写入时整组换掉各条线里这一章的计划事件
   * （features/threadPlan.ts）。不写进细纲文件。undefined = 合同里没写这个字段（手写的 Markdown、老会话的草稿）：不动原来的计划。
   */
  threads?: PlanEntry[];
  /** `threads` 里没收的那几条（类型不对、没写是哪条线……）：卡片上与写入时的日志里说出来（第 2 条）。 */
  planNotes?: string[];
}

/**
 * 解析出来的产物。`kind` 与 `CreationTarget.kind` 不完全对应：架构层五件里
 * 「角色图谱」产出的是一组角色卡、「设定清单」产出的是一组设定条目（外加分类目录），其余三件是一份文档。
 */
export type Artifact =
  | {
      kind: 'settingDoc';
      doc: SettingFileDoc;
      sections: Record<string, string>;
      config?: ConfigFields;
      /** 配置草稿里附带的文风：只在 `style.md` 空着时写过去（D14）。 */
      style?: string;
    }
  | { kind: 'characterRoster'; characters: RosterEntry[] }
  /** 设定清单：本书的分类目录（落盘时建成 `lore/` 下的目录，空的也建）与条目。 */
  | { kind: 'loreList'; categories: string[]; entries: LoreListEntry[] }
  /**
   * 一批要落盘的设定条目（完善设定，2026-10-19）。展开一条设定时第一项是目标条目（按 `relPath` 认），
   * 其余是建议拆出来的子条目（建空条目）。`questions` 是还没定、要作者拍板的问题：**只上卡片，不落盘**。
   *
   * `settle`：落定设定（二期）交来的一批——新建的与改已有的（带 `relPath`）都在里面，没有「目标条目」与子条目之分，
   * 落盘走另一条路（generation/loreSettle.ts）。
   */
  | { kind: 'loreEntries'; entries: LoreDraft[]; questions: string[]; settle?: boolean }
  /** `range` 给了就只替换大纲里落在这一段的那几条（model/outlineFile.ts 的 `mergeOutline`）。 */
  | { kind: 'outlineDoc'; text: string; range?: ChapterRange }
  | ({ kind: 'plot' } & PlotFields)
  /** 一批细纲：一章一份，按章号升序，只含区间内的章。 */
  | { kind: 'plotBatch'; items: BlueprintItem[]; range: ChapterRange }
  | { kind: 'manuscript'; text: string };

/** 章号闭区间。 */
export interface ChapterRange {
  from: number;
  to: number;
}

/**
 * 按 action 解析。**绝不抛**：解析这一步出异常，用户丢的是刚花掉的那次调用。
 * 实在认不出就退回一个「全文塞进主字段」的产物，让他至少能手工取用。
 *
 * 架构层要看 target 才分得清是哪一件（五件同属一个阶段）；其余阶段只看 action。单条设定（展开）也在架构层，
 * 按目标认，**不做全文兜底**：解析不了就是空的，没有落盘卡片（{@link parseLoreExpansion}）。落定设定（二期）
 * 按能力认、排在设定清单（`doc === 'lore'`）之前——两者目标相同，同样不做全文兜底（{@link parseLoreSettle}）。
 *
 * `range` 只对两层有意义：大纲（续写的那一段，落盘时按区间合并）与细纲（**给了区间
 * 就是一批**，按批次合同严格解码，不做全文兜底——见 {@link parsePlotStrict} 为什么）。
 */
export function parseArtifact(
  action: CreationAction,
  raw: string,
  target?: CreationTarget,
  range?: ChapterRange
): Artifact {
  const text = stripCodeFence(raw).trim();
  switch (action.stage) {
    case 'manuscript':
      return { kind: 'manuscript', text };
    case 'outline':
      // 大纲是 Markdown，没有 JSON 可解——原样收下。
      return range ? { kind: 'outlineDoc', text, range } : { kind: 'outlineDoc', text };
    case 'plot':
      if (range && action.capability === 'generate') {
        return { kind: 'plotBatch', items: parsePlotBatch(text, range), range };
      }
      return { kind: 'plot', ...(parsePlotStrict(text) ?? { sections: { ...emptyPlotSections(), 关键事件: text } }) };
    case 'setting': {
      if (action.capability === 'settle') {
        return { kind: 'loreEntries', settle: true, ...parseLoreSettle(text) };
      }
      if (target?.kind === 'lore') {
        return { kind: 'loreEntries', ...parseLoreExpansion(text, target.relPath) };
      }
      const doc: SettingDoc = target?.kind === 'setting' ? target.doc : 'config';
      if (doc === 'characters') {
        return { kind: 'characterRoster', characters: parseRoster(text) };
      }
      return doc === 'lore' ? { kind: 'loreList', ...parseLoreList(text) } : parseSettingArtifact(doc, text);
    }
  }
}

/** 产物是不是空的。空产物不必问「写不写」——写下去只会得到一个空文件。 */
export function isArtifactEmpty(artifact: Artifact): boolean {
  switch (artifact.kind) {
    case 'outlineDoc':
    case 'manuscript':
      return !artifact.text.trim();
    case 'settingDoc':
      return !Object.values(artifact.sections).some((v) => v.trim());
    case 'characterRoster':
      return artifact.characters.length === 0;
    case 'loreList':
      return artifact.entries.length === 0;
    case 'loreEntries':
      return artifact.entries.length === 0;
    case 'plot':
      return !Object.values(artifact.sections).some((v) => v.trim());
    case 'plotBatch':
      return artifact.items.length === 0;
  }
}

/** 一句话描述，给落盘卡片与气泡末尾那一行用（「细纲 · 6/7 节」「角色图谱 · 5 人」）。 */
export function describeArtifact(artifact: Artifact): string {
  switch (artifact.kind) {
    case 'settingDoc': {
      const keys = SETTING_SECTION_KEYS[artifact.doc];
      const filled = keys.filter((k) => artifact.sections[k]?.trim()).length;
      return `${SETTING_TITLE[artifact.doc]} · ${filled}/${keys.length} 节`;
    }
    case 'characterRoster':
      return `角色图谱 · ${artifact.characters.length} 人`;
    case 'loreList':
      return `设定清单 · ${artifact.entries.length} 条 · ${artifact.categories.length} 个分类`;
    case 'loreEntries':
      return describeLoreEntries(artifact);
    case 'outlineDoc':
      return `情节大纲 · ${artifact.text.length} 字`;
    case 'plot': {
      const filled = Object.values(artifact.sections).filter((v) => v.trim()).length;
      return `细纲 · ${filled}/${PLOT_SECTION_KEYS.length} 节`;
    }
    case 'plotBatch': {
      const nos = artifact.items.map((b) => b.no);
      const span = nos.length > 1 ? `第 ${nos[0]}–${nos[nos.length - 1]} 章` : `第 ${nos[0]} 章`;
      const fresh = new Set(artifact.items.flatMap((b) => b.newCharacters.map((c) => c.name))).size;
      return `细纲 · ${span}（${nos.length} 章）${fresh > 0 ? ` · 新角色 ${fresh} 人` : ''}`;
    }
    case 'manuscript':
      return `正文 · ${artifact.text.length} 字`;
  }
}

/** 写成「（未交代）」的节不算展开了。 */
const UNTOLD = /^[（(]\s*未交代\s*[)）]$/u;

/**
 * 「设定 · 天机阁 · 展开 3/3 节 + 暗设 · 拆出 2 条 · 还没定的 3 问」；落定设定是「落定设定 · 4 条（改已有的 1 条）·
 * 还没定的 2 问」（改不改已有的按气泡里带没带路径算，落盘时还会按磁盘再认一遍，卡片上那两行以那一遍为准）。
 */
function describeLoreEntries(artifact: Extract<Artifact, { kind: 'loreEntries' }>): string {
  const [head, ...rest] = artifact.entries;
  const parts: string[] = [];
  if (artifact.settle) {
    const old = artifact.entries.filter((e) => e.relPath).length;
    parts.push(`落定设定 · ${artifact.entries.length} 条${old > 0 ? `（改已有的 ${old} 条）` : ''}`);
  } else if (head?.relPath) {
    const { visible, hidden } = splitLoreHidden(head.body);
    const filled = pickSections(visible, LORE_BODY_KEYS);
    const n = LORE_BODY_KEYS.filter((k) => hasContent(filled[k]) && !UNTOLD.test(filled[k].trim())).length;
    parts.push(`设定 · ${head.title} · 展开 ${n}/${LORE_BODY_KEYS.length} 节${hidden ? ' + 暗设' : ''}`);
  } else {
    parts.push(`设定 · ${artifact.entries.length} 条`);
  }
  if (!artifact.settle && head?.relPath && rest.length > 0) {
    parts.push(`拆出 ${rest.length} 条`);
  }
  if (artifact.questions.length > 0) {
    parts.push(`还没定的 ${artifact.questions.length} 问`);
  }
  return parts.join(' · ');
}

const SETTING_TITLE: Record<SettingFileDoc, string> = {
  config: '小说配置',
  premise: '故事前提',
  world: '世界观',
};

// ---------------------------------------------------------------- 细纲

/** JSON 里七节的别名：蓝图合同用的是英文键。 */
const PLOT_KEY_ALIASES: Record<(typeof PLOT_SECTION_KEYS)[number], string[]> = {
  梗概: ['梗概', 'synopsis', 'summary'],
  出场人物: ['出场人物', 'characters', '出场角色', '人物'],
  时间地点: ['时间地点', 'timePlace', 'time_place'],
  关键事件: ['关键事件', 'keyEvents', 'key_events', 'events', '事件'],
  看点: ['看点', 'highlights'],
  状态变更: ['状态变更', 'stateChange', 'state_change'],
  连续性事实: ['连续性事实', 'continuityFacts'],
};

/**
 * 只走前两层，**不做全文兜底**。解析不出结构就返回 undefined。
 *
 * 批量路径（工程页一次给几十章写细纲）必须用这个：那里没有人逐份过目，
 * 而全文兜底会把模型的一句「我不太确定这一章写什么」变成一份「已规划」的
 * 细纲——流水线状态从此开始撒谎，紧接着的批量写正文会照着这份垃圾往下写。
 *
 * 创作页反过来走 {@link parseArtifact} 的兜底：那里产物就摊在屏幕上，
 * 用户看得见它是什么，兜底至少留住了这次调用的钱。
 */
export function parsePlotStrict(text: string): PlotFields | undefined {
  const outer = objectOf(text);
  // 单章也用批次合同的单项形式（第 22 条：生成与落定两个入口契约一致），
  // 模型答的是 `{"blueprints":[{…}]}`——取里面那一项。
  const wrapped = Array.isArray(outer?.blueprints) ? outer.blueprints[0] : undefined;
  const fromJson =
    wrapped && typeof wrapped === 'object' && !Array.isArray(wrapped) ? (wrapped as Record<string, unknown>) : outer;
  if (fromJson) {
    const sections = emptyPlotSections();
    for (const key of PLOT_SECTION_KEYS) {
      sections[key] = toSectionText(pickAlias(fromJson, PLOT_KEY_ALIASES[key]));
    }
    // 出场人物是一行名单（「林昭、沈氏」），不是一条一行的列表——与蓝图落盘的样子一致。
    const cast = strList(pickAlias(fromJson, PLOT_KEY_ALIASES.出场人物));
    if (cast.length > 0) {
      sections.出场人物 = cast.join('、');
    }
    // 关键事件一条一行，与批次同一套规矩：给成一段字也按换行与分号切成条。
    const events = keyEventList(pickAlias(fromJson, PLOT_KEY_ALIASES.关键事件));
    if (events) {
      sections.关键事件 = events.map((e) => `- ${e}`).join('\n');
    }
    // 语法合法但完全不相干的 JSON（`{"text":"..."}`）认下来会得到一份空细纲
    // **并且不再降级**，比解析失败更糟。
    if (Object.values(sections).some((v) => v.trim())) {
      const settings = fromJson.settings ?? fromJson.设定;
      // 叙事线的计划（二期）：与批次同一套解码（第 22 条）；没写就不带，写入时不动原来的计划。
      const plan = decodePlanEntries(fromJson.threads ?? fromJson.叙事线, num(fromJson.chapterNumber) ?? 0);
      return {
        sections,
        title: clipTitle(str(fromJson.title ?? fromJson.标题)),
        targetWords: num(fromJson.targetWords ?? fromJson.目标字数),
        // 「设定」一节：合同里可选，没写就不带（落盘时沿用磁盘那份）。`isNew` 的另记一份，采纳时建空条目。
        ...(settings !== undefined ? { lore: loreLinesFromJson(settings), ...newLoreOf(settings) } : {}),
        ...(plan.entries ? { threads: plan.entries } : {}),
        ...(plan.notes.length > 0 ? { planNotes: plan.notes } : {}),
      };
    }
  }

  const picked = pickSections(text, PLOT_SECTION_KEYS) as PlotSections;
  return Object.values(picked).some((v) => v.trim()) ? { sections: { ...emptyPlotSections(), ...picked } } : undefined;
}

/**
 * 蓝图 `settings` 里 `isNew` 的那几行（写法同批次的 `blueprintSettings`）：名字截长，同名只留第一行。
 * 一行都没有就不带这个字段。
 */
function newLoreOf(raw: unknown): { newLore?: LoreLine[] } {
  if (!Array.isArray(raw)) {
    return {};
  }
  const flagged = new Set<string>();
  for (const item of raw) {
    const o = item && typeof item === 'object' ? (item as Record<string, unknown>) : undefined;
    if (o && (o.isNew === true || o.isNew === 'true' || o.新 === true)) {
      flagged.add(normalizeLoreName(str(o.name ?? o.title ?? o.名称 ?? o.名字)));
    }
  }
  const fresh = loreLinesFromJson(raw).filter((line) => flagged.has(normalizeLoreName(line.name)));
  return fresh.length > 0 ? { newLore: fresh } : {};
}

/**
 * 一批细纲：按批次合同严格解码，只留区间内的章、同号只留第一份，按章号升序。
 *
 * 解不出来就是空的——采纳时据此说「解析不出」，不写任何东西。生成那一步的漏章、
 * 重复章由生成链当场报错（fail-closed），走到这里的是已经过了那一关的规范化结果，
 * 或者作者在气泡里改过的那一份。
 */
export function parsePlotBatch(text: string, range: ChapterRange): BlueprintItem[] {
  const decoded = decodeBlueprints(text);
  if (!decoded.ok) {
    return [];
  }
  const seen = new Set<number>();
  return decoded.items
    .filter((b) => b.no >= range.from && b.no <= range.to && !seen.has(b.no) && (seen.add(b.no), true))
    .sort((a, b) => a.no - b.no);
}

// ---------------------------------------------------------------- 架构

/** 各件兜底塞进哪一节：那一件的主体，也就是「填过没有」看的那一节。 */
const SETTING_FALLBACK: Record<SettingFileDoc, string> = {
  config: '核心梗概',
  premise: '核心冲突链',
  world: '规则与漏洞',
};

/**
 * 小说配置 / 前提 / 世界观：JSON 同名键 → Markdown 小节 → 全文塞进主体那一节。
 *
 * 配置另外认两种形状：生成链交来的规范化草稿（带 frontmatter 的 `config.md` 全文，
 * 末尾可能有一节「文风」），以及上游合同的英文键 JSON（模型第一次调用的原样输出）。
 */
export function parseSettingArtifact(doc: SettingFileDoc, text: string): Extract<Artifact, { kind: 'settingDoc' }> {
  if (doc === 'config') {
    const special = parseConfigDraft(text);
    if (special) {
      return special;
    }
  }
  const keys = SETTING_SECTION_KEYS[doc];
  const obj = objectOf(text);
  const sections: Record<string, string> = Object.fromEntries(keys.map((k) => [k, '']));
  let config: ConfigFields | undefined;

  if (obj) {
    for (const key of keys) {
      sections[key] = toSectionText(obj[key]);
    }
    if (doc === 'config') {
      config = {
        genre: str(obj.genre ?? obj.类型) || undefined,
        subGenre: str(obj.subGenre ?? obj.子类型) || undefined,
        audience: str(obj.audience ?? obj.targetAudience ?? obj.受众) || undefined,
        structure: pickEnum<PlotStructure>(obj.structure ?? obj.plotStructure, PLOT_STRUCTURES),
        pov: pickEnum<NarrativePov>(obj.pov ?? obj.narrativePOV, NARRATIVE_POVS),
        totalChapters: num(obj.totalChapters ?? obj.总章数),
        wordsPerChapter: num(obj.wordsPerChapter ?? obj.每章字数),
      };
    }
  }
  if (!Object.values(sections).some((v) => v.trim())) {
    const picked = pickSections(text, keys);
    for (const key of keys) {
      sections[key] = picked[key] ?? '';
    }
  }
  if (!Object.values(sections).some((v) => v.trim()) && text.trim()) {
    sections[SETTING_FALLBACK[doc]] = text.trim();
  }
  return { kind: 'settingDoc', doc, sections, config };
}

/**
 * 配置的两种特殊形状（见 {@link parseSettingArtifact}）。都认不出返回 undefined，
 * 回到通用的三层降级。
 */
function parseConfigDraft(text: string): Extract<Artifact, { kind: 'settingDoc' }> | undefined {
  const pickConfig = (c: ConfigFields & { genre?: string; subGenre?: string; audience?: string }): ConfigFields => ({
    genre: c.genre || undefined,
    subGenre: c.subGenre || undefined,
    audience: c.audience || undefined,
    structure: c.structure,
    pov: c.pov,
    totalChapters: c.totalChapters,
    wordsPerChapter: c.wordsPerChapter,
    // 草稿是 `config.md` 全文，frontmatter 里带着作者的分段格式（mergeWithAuthor 从磁盘那份抄来的）。
    paragraphStyle: c.paragraphStyle,
    breakOnPeriod: c.breakOnPeriod,
  });

  if (/^---\s*\r?\n/.test(text)) {
    const book = parseBookConfig(text, '');
    const style = pickSections(parseMarkdown(text).body, [STYLE_DRAFT_HEADING])[STYLE_DRAFT_HEADING].trim();
    return {
      kind: 'settingDoc',
      doc: 'config',
      sections: { ...book.sections },
      config: pickConfig(book),
      ...(style ? { style } : {}),
    };
  }

  const decoded = decodeNovelConfig(text);
  if (!decoded.ok || !Object.values(decoded.value.sections).some((v) => v?.trim())) {
    return undefined;
  }
  const { value } = decoded;
  const sections: Record<string, string> = Object.fromEntries(SETTING_SECTION_KEYS.config.map((k) => [k, '']));
  for (const [k, v] of Object.entries(value.sections)) {
    sections[k] = v ?? '';
  }
  return {
    kind: 'settingDoc',
    doc: 'config',
    sections,
    config: pickConfig(value),
    ...(value.writingStyle ? { style: value.writingStyle } : {}),
  };
}

/**
 * 角色图谱：`{characters:[{name, role, 身份, 性格, …}]}` → 裸数组 → 每个 `## 名字` 一人。
 *
 * Markdown 那一层把整节内容当作「身份」：模型不按 JSON 答时，能留住的就是
 * 「这个人是谁」这一段。名字相同的只收第一个。
 */
export function parseRoster(text: string): RosterEntry[] {
  const out: RosterEntry[] = [];
  const seen = new Set<string>();
  const push = (entry: RosterEntry) => {
    if (entry.name && !seen.has(entry.name)) {
      seen.add(entry.name);
      out.push(entry);
    }
  };

  const rows = listOf(text, 'characters', 'roster', '角色', '人物');
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) {
      continue;
    }
    const o = row as Record<string, unknown>;
    const sections: Partial<CharacterSections> = {};
    for (const key of CHARACTER_SECTION_KEYS) {
      const value = toSectionText(o[key]);
      if (value) {
        sections[key] = value;
      }
    }
    if (!sections.身份) {
      const identity = str(o.identity ?? o.profile ?? o.description ?? o.简介);
      if (identity) {
        sections.身份 = identity;
      }
    }
    push({
      name: clipTitle(str(o.name ?? o.姓名 ?? o.名字)),
      role: str(o.role ?? o.定位 ?? o.角色定位),
      aliases: strList(o.aliases ?? o.别名),
      gender: normalizeGender(o.性别 ?? o.gender),
      sections,
    });
  }
  if (out.length > 0) {
    return out;
  }

  // Markdown：每个 `## 名字` 一节。
  const lines = text.split(/\r?\n/);
  let current: { name: string; buf: string[] } | undefined;
  const flush = () => {
    if (current) {
      const body = current.buf.join('\n').trim();
      push({ name: clipTitle(current.name), role: '', aliases: [], sections: body ? { 身份: body } : {} });
    }
  };
  for (const line of lines) {
    const m = /^##\s+(.+?)\s*$/.exec(line);
    if (m) {
      flush();
      current = { name: m[1].replace(/[（(].*$/, '').trim(), buf: [] };
    } else {
      current?.buf.push(line);
    }
  }
  flush();
  return out;
}

// ---------------------------------------------------------------- 取值工具

/** 最外层 JSON 对象。不是对象（数组、纯文本）返回 undefined。 */
function objectOf(text: string): Record<string, unknown> | undefined {
  const json = extractJsonObject(text);
  if (!json) {
    return undefined;
  }
  try {
    const data: unknown = JSON.parse(json);
    return typeof data === 'object' && data !== null && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 清单：`{characters:[…]}` → `[…]` 裸数组。
 *
 * 模型漏掉外层键是每天都会遇到的事；键名认不出时取第一个数组值——
 * `{"角色列表":[…]}` 这种也别丢。
 */
function listOf(text: string, ...keys: string[]): unknown[] {
  // 整段就是一个数组时先认数组：只有一个人的裸数组 `[{"name":"林昭","aliases":[…]}]`
  // 里，「第一个 `{` 到最后一个 `}`」恰好是那个人自己——当成外层对象去取数组键，
  // 取到的是他的 aliases，名单就成了空的。
  if (text.trimStart().startsWith('[')) {
    const bare = bareArray(text);
    if (bare) {
      return bare;
    }
  }
  const obj = objectOf(text);
  if (obj) {
    for (const key of keys) {
      if (Array.isArray(obj[key])) {
        return obj[key] as unknown[];
      }
    }
    const firstArray = Object.values(obj).find((v) => Array.isArray(v));
    if (Array.isArray(firstArray)) {
      return firstArray;
    }
  }
  return bareArray(text) ?? [];
}

function bareArray(text: string): unknown[] | undefined {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start === -1 || end <= start) {
    return undefined;
  }
  try {
    const data: unknown = JSON.parse(text.slice(start, end + 1));
    return Array.isArray(data) ? data : undefined;
  } catch {
    return undefined;
  }
}

function pickAlias(obj: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    if (obj[key] !== undefined) {
      return obj[key];
    }
  }
  return undefined;
}

function pickEnum<T extends string>(v: unknown, values: readonly T[]): T | undefined {
  const s = str(v).toLowerCase();
  return values.find((x) => x === s);
}

/**
 * 标题长度收口。
 *
 * 标题会变成文件名（`012-<标题>.md`），而模型很爱把一整句梗概当标题。
 * 在标点处断一次再截断，比硬切 18 个字读起来像个标题。
 */
function clipTitle(text: string): string {
  const head = text.split(/[。！？；;\n]/)[0].trim() || text.trim();
  return head.length > 18 ? head.slice(0, 18) : head;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
}

/** 字符串数组；写成 `a、b` 的一个字符串也拆开。 */
function strList(v: unknown): string[] {
  if (Array.isArray(v)) {
    return v.map(str).filter(Boolean);
  }
  const s = str(v);
  return s ? s.split(/[,，、]/).map((x) => x.trim()).filter(Boolean) : [];
}

function num(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.trim()) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
}
