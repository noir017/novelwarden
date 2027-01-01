/**
 * 设定的格式定义：细纲「设定」一节的一行一条、条目的一句话简介与分类、怎么认「同一个东西」。
 *
 * **纯函数、零 I/O**，与 plotFile.ts / threadFile.ts 同类；条目的读写在 model/project.ts，
 * 名录（谁出现在哪几章、哪些还没建条目）在 views/lore.ts。
 *
 * ## 两处存储，各管一件事
 *
 * - **每章出现了哪些设定** → 那一章细纲的「设定」一节（`Plot.lore`）。写之前是计划（这一章打算用到、
 *   要引入哪些），定稿后是实际（正文里真出现的，以及这一章新确立的定义或规则）。名录只认定稿过的，
 *   和出场人物同一个道理（第 14 条）。会变的状态（谁拿走了、毁了没）不在这里记——照旧进连续性事实，
 *   名录按条目的名字去那里认，不保留两份。
 * - **每个东西是什么** → `lore/<分类>/<名>.md`，一条一份，作者可以手改。只写不随章节变的事（概要、规则与边界、暗设）：
 *   它此刻的样子没有一节，从各章细纲的「设定」一节与连续性事实现算（一类信息一个写入处，2026-12-02）。
 *
 * ## 分类就是目录
 *
 * 条目所在目录相对 `lore/` 的路径就是它的分类，可以多层（`宗门/正道/青云宗.md` 的分类是
 * `宗门/正道`），根目录下的是「未分类」。**没有固定的分类表**：每本书自己的目录树就是它的分类表
 * （作者定案：每本书的分类不一样）。不另设字段，作者把文件拖到别的目录就是改分类，不会出现
 * 「字段说 A、目录说 B」两份真相。「设定」一节里的 `〔分类〕` 只是给还没建条目的名字定去向用的建议。
 */
import { attachEvidence } from './continuity';
import { hasContent } from './markdown';
import { CHANGES_KEY } from './types';
import type { LoreEntry } from './types';

/** 「设定」一节的小节名。 */
export const PLOT_LORE_KEY = '设定';

/** 「设定」一节一行的长度上限（字）与最多几行。提示词、解码与解析共用这一份。 */
export const LORE_LINE_LIMITS = {
  lines: 12,
  name: 32,
  category: 40,
  note: 60,
} as const;

/**
 * 条目的字数上限（新增第 27 条：设定条目不能无限膨胀）。正文两节只是机器写入时的格式，
 * 作者写成什么样都照读；整合、建条目的提示词按这几个数做减法。`body` 指明面两节合计，
 * 「暗设」另算（完善设定，2026-10-19）。
 */
export const LORE_ENTRY_LIMITS = {
  brief: 40,
  概要: 150,
  规则与边界: 250,
  body: 450,
  暗设: 200,
} as const;

/** 机器写条目正文时用的两节（明面）。 */
export const LORE_BODY_KEYS = ['概要', '规则与边界'] as const;

/**
 * 展开一条设定（完善设定，2026-10-19）交回来的那几样的上限：关键词几个、建议拆出几条子条目、附几条还没定的
 * 问题、一条问题多长。提示词（context/loreExpandPrompt.ts）与解码（features/loreExpand.ts）共用。条目本身的
 * 字数照 {@link LORE_ENTRY_LIMITS}（第 27 条）。
 */
export const LORE_EXPAND_LIMITS = {
  keywords: 8,
  children: 3,
  questions: 5,
  question: 60,
} as const;

/**
 * 落定设定（完善设定二期）一次最多写几条。讨论里定下的东西再多，一次也只落这么多——多出来的丢掉、写进说明，
 * 下一轮接着落。关键词与问题的上限同 {@link LORE_EXPAND_LIMITS}，条目字数同 {@link LORE_ENTRY_LIMITS}（第 27 条）。
 */
export const LORE_SETTLE_LIMITS = {
  entries: 12,
} as const;

/**
 * 可选的第四节：读者还不知道的真相（完善设定，2026-10-19）。规划时（设定 / 大纲 / 细纲）带，
 * 写正文时不带——揭开靠那一章的细纲。以它开头的二级标题都认（`## 暗设`、`## 暗设（未揭示）`）。
 */
export const LORE_HIDDEN_KEY = '暗设';

/**
 * 规划时（设定 / 大纲 / 细纲）暗设进上下文用的标题（不带 `## `）：作者写的是 `## 暗设` 还是 `## 暗设（未揭示）`，
 * 一律换成这一个，让模型知道这一节是读者还不知道的事。装配（context/layers/render.ts 的 `renderLoreFull` / `renderCharacter`）与
 * 细纲、大纲的提示词（context/prompts.ts）共用，提示词指的就是上下文里写着的那个标题。
 */
export const LORE_HIDDEN_MARK = `${LORE_HIDDEN_KEY}（读者还不知道）`;

/**
 * 工程页「新建设定」写进正文的那段占位的开头。认「还只有一句话」的条目（{@link loreThin}）
 * 要把它当空的，所以写的地方（features/characters.ts）与认的地方共用这一份。
 */
export const LORE_PLACEHOLDER_PREFIX = '（在这里写这条设定';

const HIDDEN_HEADING = new RegExp(`^##(?!#)\\s*${LORE_HIDDEN_KEY}`, 'u');
const CHANGES_HEADING = new RegExp(`^##(?!#)\\s*${CHANGES_KEY}\\s*[:：]?\\s*$`, 'u');
const ANY_HEADING = /^#{1,2}(?!#)\s*\S/u;

/**
 * 把条目正文拆成明面、暗设与「变化」。暗设 = 以「暗设」开头的二级标题，到下一个一、二级标题或文末为止；有几节都收（按出现顺序
 * 接起来）。「变化」一节（带章号的长期改变，model/slice.ts）同样单拿出来：它按章切片才能带，不算明面。`visible` 是去掉这些节之后的
 * 正文，`hidden` / `changes` 是那几节的内容（不含标题）。作者写成别的标题就当明面（第 1 条：认不出照常读）。**绝不抛。**
 */
export function splitLoreHidden(body: string): { visible: string; hidden: string; changes: string } {
  const visible: string[] = [];
  const hidden: string[] = [];
  const changes: string[] = [];
  let into: 'visible' | 'hidden' | 'changes' = 'visible';
  for (const line of (body ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (HIDDEN_HEADING.test(trimmed)) {
      into = 'hidden';
      continue;
    }
    if (CHANGES_HEADING.test(trimmed)) {
      into = 'changes';
      continue;
    }
    if (into !== 'visible' && ANY_HEADING.test(trimmed)) {
      into = 'visible';
    }
    (into === 'hidden' ? hidden : into === 'changes' ? changes : visible).push(line);
  }
  return { visible: tidy(visible), hidden: tidy(hidden), changes: tidy(changes) };
}

/**
 * {@link splitLoreHidden} 的逆：明面、「变化」、「暗设」拼回条目正文（整理任务写回时用：已有的变化行与暗设原样接回去）。空的节不写。
 */
export function joinLoreBody(parts: { visible: string; changes?: string; hidden?: string }): string {
  return [
    parts.visible.trim(),
    hasContent(parts.changes) ? `## ${CHANGES_KEY}\n\n${parts.changes!.trim()}` : '',
    hasContent(parts.hidden) ? `## ${LORE_HIDDEN_KEY}\n\n${parts.hidden!.trim()}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** 去掉首尾空行、把连着的空行并成一行。 */
function tidy(lines: string[]): string {
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 条目是不是「还只有一句话」（待完善）。三种：明面正文是空的（`empty`，含只剩一句话 `brief` 的）、
 * 是「新建设定」留下的占位（`placeholder`）、两节都只写着「（未交代）」（`untold`，设定清单起步时
 * 没写到的节）。都不是返回 `undefined`。**不按字数猜**——作者写了两行就是作者认为够了。
 */
export type LoreThinKind = 'empty' | 'placeholder' | 'untold';

export function loreThin(entry: Pick<LoreEntry, 'body'>): LoreThinKind | undefined {
  const { visible } = splitLoreHidden(entry.body ?? '');
  if (!visible) {
    return 'empty';
  }
  if (visible.startsWith(LORE_PLACEHOLDER_PREFIX)) {
    return 'placeholder';
  }
  const content = visible
    .split(/\r?\n/)
    .map((raw) => raw.replace(LIST_MARKER, '').trim())
    .filter((line) => line && !/^#/.test(line));
  if (content.length === 0) {
    return 'empty';
  }
  return content.every((line) => UNTOLD.test(line)) ? 'untold' : undefined;
}

const UNTOLD = /^[（(]\s*未交代\s*[)）]$/u;

/**
 * 架构 · 设定清单起步时一条正文两节合计最多几字：那是写之前排的，写到了再从定稿里
 * 整合（整合时的上限是 {@link LORE_ENTRY_LIMITS}.body）。提示词与解码共用。
 */
export const LORE_LIST_BODY_MAX = 300;

/** 「设定」一节的一行：`- 名〔分类〕：本章确立的定义或规则`。 */
export interface LoreLine {
  name: string;
  /** 分类路径（`宗门/正道`），没写是空串。 */
  category: string;
  /** 冒号后面那句；只是出现、没有新东西时是空串。 */
  note: string;
}

const LIST_MARKER = /^\s*(?:[-*·•]|\d+[.、)．])\s*/u;
const NOTHING = /^[（(]?\s*(?:无|暂无|没有|本章无)\s*[)）]?$/u;
const BRACKETED = /^(.+?)\s*[〔【[]\s*([^〕】\]]*?)\s*[〕】\]]\s*(?:[：:]\s*(.*))?$/u;

/**
 * 读回「设定」一节。**绝不抛**（第 1 条）：作者会手改，`〔〕` 写成 `【】` `[]`、没写分类、冒号全角半角
 * 都认；认不出分类的整行就是名字（有冒号就切出说明）。同一个名字（归一后）只留第一行。
 * 空行、占位文字与「（无）」跳过。
 */
export function parseLoreLines(text: string): LoreLine[] {
  const out: LoreLine[] = [];
  const seen = new Set<string>();
  for (const raw of (text ?? '').split(/\r?\n/)) {
    const line = raw.replace(LIST_MARKER, '').trim();
    if (!hasContent(line) || NOTHING.test(line)) {
      continue;
    }
    let name: string;
    let category = '';
    let note = '';
    const m = BRACKETED.exec(line);
    if (m) {
      name = m[1];
      category = m[2];
      note = m[3] ?? '';
    } else {
      const at = line.search(/[：:]/u);
      name = at >= 0 ? line.slice(0, at) : line;
      note = at >= 0 ? line.slice(at + 1) : '';
    }
    const clipped = clipLine({ name, category, note });
    const key = normalizeLoreName(clipped.name);
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(clipped);
  }
  return out;
}

/** 渲染「设定」一节。一行也没有时写「（无）」——标题在，表示这一章记过、只是没有设定。 */
export function renderLoreLines(lines: readonly LoreLine[]): string {
  if (lines.length === 0) {
    return '（无）';
  }
  return lines
    .map((l) => `- ${l.name}${l.category ? `〔${l.category}〕` : ''}${l.note ? `：${l.note}` : ''}`)
    .join('\n');
}

/** 一行按上限截短，分类规范成 `a/b`。 */
export function clipLine(line: LoreLine): LoreLine {
  return {
    name: oneLine(line.name).slice(0, LORE_LINE_LIMITS.name),
    category: normalizeLoreCategory(line.category).slice(0, LORE_LINE_LIMITS.category),
    note: oneLine(line.note).slice(0, LORE_LINE_LIMITS.note),
  };
}

/**
 * 分类路径的规范写法：反斜杠、全角斜杠都当 `/`，每一段去掉首尾空白，空段丢掉。
 * 「未分类」与根目录是同一件事，写成空串。
 */
export function normalizeLoreCategory(value: string): string {
  const parts = (value ?? '')
    .replace(/[\\／]/g, '/')
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 1 && parts[0] === '未分类') {
    return '';
  }
  return parts.join('/');
}

/** 条目的分类：slug（去掉扩展名的相对路径）的目录部分，根目录下是空串。 */
export function loreCategoryOfSlug(slug: string): string {
  const at = slug.lastIndexOf('/');
  return at > 0 ? slug.slice(0, at) : '';
}

/**
 * 认「同一个东西」用的写法：小写，去掉空白、标点与符号。`青崖镇` 与 `「青崖镇」`、
 * `Qing Ya` 与 `qingya` 算同一个。
 */
export function normalizeLoreName(value: string): string {
  return (value ?? '').toLocaleLowerCase('zh-Hans-CN').replace(/[\s\p{P}\p{S}]/gu, '');
}

/**
 * 条目的一句话：frontmatter 的 `brief`，没写就取正文第一句（跳过小标题、列表记号与「暗设」那一节——
 * 一句话会进写正文的上下文），截到 {@link LORE_ENTRY_LIMITS}.brief 字。名录那一行与上下文里「一行带」都用它。
 */
export function loreBrief(entry: Pick<LoreEntry, 'brief' | 'body'>): string {
  const brief = oneLine(entry.brief ?? '');
  if (brief) {
    return brief.slice(0, LORE_ENTRY_LIMITS.brief);
  }
  for (const raw of splitLoreHidden(entry.body ?? '').visible.split(/\r?\n/)) {
    const line = raw.replace(LIST_MARKER, '').trim();
    if (!hasContent(line) || /^#/.test(line)) {
      continue;
    }
    const first = line.split(/(?<=[。！？!?])/u)[0].trim();
    return first.slice(0, LORE_ENTRY_LIMITS.brief);
  }
  return '';
}

/** 名字表：一个名字（归一后）→ 条目。 */
export interface LoreLookup {
  find(name: string): LoreEntry | undefined;
}

/**
 * 建「名字 → 条目」表。**两趟**：先登记全部条目的标题，再登记关键词，关键词抢不走别人的标题
 * （与 views/cast.ts 的角色卡一样）。同一个键先到先得。
 */
export function createLoreLookup(entries: readonly LoreEntry[]): LoreLookup {
  const byKey = new Map<string, LoreEntry>();
  for (const entry of entries) {
    const key = normalizeLoreName(entry.title);
    if (key && !byKey.has(key)) {
      byKey.set(key, entry);
    }
  }
  for (const entry of entries) {
    for (const keyword of entry.keywords) {
      const key = normalizeLoreName(keyword);
      if (key && !byKey.has(key)) {
        byKey.set(key, entry);
      }
    }
  }
  return { find: (name) => byKey.get(normalizeLoreName(name)) };
}

/**
 * 词 → 小写。名录要拿每一章的每条连续性事实去对每一条设定的每个词，几百章的书是几十万次，而词总共只有几百个：
 * 带地区的大小写转换每次都算一遍，占到刷新工程页的六七成。
 */
const lowerWords = new Map<string, string>();

function lowerWord(word: string): string {
  let lower = lowerWords.get(word);
  if (lower === undefined) {
    if (lowerWords.size >= 20_000) {
      lowerWords.clear();
    }
    lower = word.toLocaleLowerCase('zh-Hans-CN');
    lowerWords.set(word, lower);
  }
  return lower;
}

/**
 * 一段文字有没有提到这个条目：标题或任一关键词（至少两个字）作为子串出现，不分大小写。
 * 返回命中的那个词，没提到是 undefined。展开一条设定找用到它的句子、记设定时挑已有条目用它；连续性事实认条目、
 * 上下文关键词命中要看别的名字，用 {@link loreMentionsIn}。
 */
export function loreMentionIn(text: string, entry: Pick<LoreEntry, 'title' | 'keywords'>): string | undefined {
  const haystack = (text ?? '').toLocaleLowerCase('zh-Hans-CN');
  for (const word of [entry.title, ...entry.keywords]) {
    const w = (word ?? '').trim();
    if (w.length >= 2 && haystack.includes(lowerWord(w))) {
      return w;
    }
  }
  return undefined;
}

/**
 * 一段文字提到了哪几个条目，**最长匹配**（2026-10-25）：与 {@link loreMentionIn} 一样按标题或关键词（至少两个字）认，
 * 但一个词**每一处**都落在一个更长的别人的名字里时不算——「潜入圣地秘境」里的「秘境」不算提到「秘境」那一条，
 * 「这个秘境」「秘境的规矩」照算。别人的名字是别的条目的标题与关键词，再加 `names`（名录里记着、还没建条目的名字，
 * 本章细纲「设定」一节点的名字）。
 *
 * 从前一律按子串认：写到后面，上位概念（「秘境」「魔法」）一提具体的东西就整条进上下文，挤掉具体那几条；整合时
 * 连续性事实只要带这两个字就挂到上位概念名下，各个具体秘境的规则一条条并进去。装配器的关键词命中、名录认连续性事实
 * 用它；返回条目 → 命中的那个词，按 `entries` 的顺序。
 */
export function loreMentionsIn<T extends Pick<LoreEntry, 'title' | 'keywords'>>(
  text: string,
  entries: readonly T[],
  names: readonly string[] = []
): Map<T, string> {
  const out = new Map<T, string>();
  const haystack = (text ?? '').toLocaleLowerCase('zh-Hans-CN');
  if (!haystack.trim()) {
    return out;
  }
  /** 文字里每一处名字：从哪到哪、是哪一条的（名录里另记着的名字没有 `owner`）。 */
  const spans: { start: number; end: number; owner?: T; word: string }[] = [];
  const find = (word: string, owner?: T): void => {
    const w = (word ?? '').trim();
    if (w.length < 2) {
      return;
    }
    const key = lowerWord(w);
    for (let at = haystack.indexOf(key); at >= 0; at = haystack.indexOf(key, at + 1)) {
      spans.push({ start: at, end: at + key.length, owner, word: w });
    }
  };
  for (const entry of entries) {
    for (const word of [entry.title, ...entry.keywords]) {
      find(word, entry);
    }
  }
  for (const name of names) {
    find(name);
  }
  const covered = (s: (typeof spans)[number]): boolean =>
    spans.some((o) => o.owner !== s.owner && o.end - o.start > s.end - s.start && o.start <= s.start && s.end <= o.end);
  for (const entry of entries) {
    for (const word of [entry.title, ...entry.keywords]) {
      const w = (word ?? '').trim();
      if (spans.some((s) => s.owner === entry && s.word === w && !covered(s))) {
        out.set(entry, w);
        break;
      }
    }
  }
  return out;
}

/** 写一章时设定的高优档：常驻底盘 → 本章细纲「设定」一节点名（R0）→ 关键词命中（R1）。 */
export type LoreRank = 'always' | 'named' | 'mentioned';

export interface RankedLore {
  entry: LoreEntry;
  rank: LoreRank;
  /** 本章细纲「设定」一节点到它的那一行（常驻的也记上，好带本章说明）。 */
  line?: LoreLine;
  /** 关键词命中：命中的词与出处（`haystacks` 里的 `where`）。 */
  hit?: string;
  where?: string;
}

/**
 * 写第 N 章该先看哪几条设定，**装配器的 lore 层与 `brief` 共用这一份口径**（纯函数，不读盘）：
 *
 * 1. 常驻底盘：`alwaysInclude: true` 的条目，按 `entries` 的顺序；
 * 2. R0 本章细纲「设定」一节点名、有条目的，按细纲里的顺序；
 * 3. R1 关键词命中：`haystacks` 依次找，最长匹配（{@link loreMentionsIn}，`names` 是另记着的名字）。
 *
 * `archived: true`（归档）的条目跳过常驻底盘与 R1——不会被动躺枪；但 R0 细纲显式点名不受影响，作者点名就能把归档条目完整调回来。
 *
 * 一条只出现一次，落在最高的那一档。近几章出现过的（R2）与其余条目（R3）由调用方各自排。
 */
export function rankLore(
  entries: readonly LoreEntry[],
  opts: {
    named?: readonly LoreLine[];
    haystacks?: readonly { text: string; where?: string }[];
    names?: readonly string[];
    /** 隐式关键词召回（R1）候选过滤：正文按章切片时排除后文才可见的条目，显式点名与常驻底盘不受影响。 */
    implicitFilter?: (entry: LoreEntry) => boolean;
  } = {}
): RankedLore[] {
  const out = new Map<string, RankedLore>();
  for (const entry of entries) {
    if (entry.alwaysInclude && !entry.archived) {
      out.set(entry.slug, { entry, rank: 'always' });
    }
  }
  const lookup = createLoreLookup(entries);
  for (const line of opts.named ?? []) {
    const entry = lookup.find(line.name);
    if (!entry) {
      continue;
    }
    const had = out.get(entry.slug);
    if (!had) {
      out.set(entry.slug, { entry, rank: 'named', line });
    } else if (!had.line) {
      had.line = line;
    }
  }
  const implicitEntries = opts.implicitFilter ? entries.filter(opts.implicitFilter) : entries;
  for (const { text, where } of opts.haystacks ?? []) {
    for (const [entry, hit] of loreMentionsIn(text, implicitEntries, opts.names ?? [])) {
      if (entry.archived || out.has(entry.slug)) {
        continue;
      }
      out.set(entry.slug, { entry, rank: 'mentioned', hit, ...(where ? { where } : {}) });
    }
  }
  // 按档登记，Map 的插入顺序就是档位顺序。
  return [...out.values()];
}

/** 条目的明面文字：一句话 + 剥掉「暗设」的正文。连带扫描与词法检索只看它（写正文不看暗设，暗设里的词也不该牵出别的条目）。 */
export function loreVisibleText(entry: Pick<LoreEntry, 'brief' | 'body'>): string {
  return [oneLine(entry.brief ?? ''), splitLoreHidden(entry.body ?? '').visible].filter(Boolean).join('\n');
}

/** 连带带出的一条：被哪一条（`via`）的明面提到、命中的是哪个词。 */
export interface LinkedLore {
  entry: LoreEntry;
  via: LoreEntry;
  hit: string;
}

/**
 * 一层连带：拿 `sources`（已经带上的条目）的明面（`visible`，缺省 {@link loreVisibleText}；装配时给按章切片后的明面）再扫一遍别的条目的标题与关键词，最长匹配
 * （{@link loreMentionsIn}，`names` 同 {@link rankLore}）。参照 NovelAI 的 Cascading Activation 与 SillyTavern 的递归扫描
 * （`world-info.js:5096`），但**只扩一层**：带出来的不再拿去扫——级联几层之后半本设定都会被拖进来（NovelCrafter 官方对
 * Relations 递归的警告）。`taken` 里的（已经带上的）不重复带；一条只记第一个带出它的，先按 `sources`、再按 `entries` 的顺序。
 */
export function cascadeLore(
  entries: readonly LoreEntry[],
  sources: readonly LoreEntry[],
  opts: { taken?: ReadonlySet<string>; names?: readonly string[]; visible?: (entry: LoreEntry) => string } = {}
): LinkedLore[] {
  const out = new Map<string, LinkedLore>();
  const visibleOf = opts.visible ?? loreVisibleText;
  for (const via of sources) {
    for (const [entry, hit] of loreMentionsIn(visibleOf(via), entries, opts.names ?? [])) {
      if (!entry.archived && entry.slug !== via.slug && !opts.taken?.has(entry.slug) && !out.has(entry.slug)) {
        out.set(entry.slug, { entry, via, hit });
      }
    }
  }
  return [...out.values()];
}

/**
 * 机器写进条目的关键词过一遍（建条目、整合、设定清单）：**人名不要**（角色卡上的名字与别称——
 * 真跑时模型把「沈怀山」写成了「伪人」的关键词，写正文时一提到这个人就把「伪人」整条带进来），
 * **别的条目的标题不要**（「青羊镇」与「沈家老宅」互相写进对方的关键词，提到一个就命中两条），
 * **名录里另记着的名字不要**（`recorded`：定稿时单独记下、还没建条目的。「魔法体系」把「寒冰锁」收成
 * 关键词，往后各章记下的「寒冰锁」都被认成「魔法体系」，它永远建不出自己的条目——旧的整本重扫就是
 * 这样把几十个法术并进了一条），一个字的不要（子串命中会到处撞），与本条标题重复的去掉。
 * 作者手写的关键词不经过这里：作者认定两个名字是同一个东西，自己加。
 */
export function cleanLoreKeywords(
  title: string,
  keywords: readonly string[],
  others: { titles: readonly string[]; people: readonly string[]; recorded?: readonly string[] }
): string[] {
  const self = normalizeLoreName(title);
  const banned = new Set(
    [...others.titles, ...others.people, ...(others.recorded ?? [])].map(normalizeLoreName).filter((k) => k && k !== self)
  );
  const out: string[] = [];
  const seen = new Set<string>([self]);
  for (const raw of keywords) {
    const word = oneLine(raw);
    const key = normalizeLoreName(word);
    if (Array.from(word).length < 2 || !key || seen.has(key) || banned.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(word);
  }
  return out;
}

function oneLine(value: string): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------- 模型给的「设定」

/**
 * 模型输出里的「设定」字段 → 一行一条。写法五花八门都收（第 1 条）：
 * `[{name, category, fact}]`（`title` / `note` / `说明` 也认）、`["名〔分类〕：说明"]`、整段多行字符串。
 * 定稿、单独记设定、排细纲（`settings`）三处共用。
 */
export function loreLinesFromJson(value: unknown): LoreLine[] {
  if (typeof value === 'string') {
    return parseLoreLines(value);
  }
  if (!Array.isArray(value)) {
    return [];
  }
  const out: LoreLine[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    let line: LoreLine | undefined;
    if (typeof item === 'string') {
      line = parseLoreLines(item)[0];
    } else if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
      const obj = item as Record<string, unknown>;
      const text = (v: unknown): string => (typeof v === 'string' ? v : '');
      line = clipLine({
        name: text(obj.name ?? obj.title ?? obj.名称 ?? obj.名字),
        category: text(obj.category ?? obj.分类),
        note: text(obj.fact ?? obj.note ?? obj.说明 ?? obj.事实),
      });
    }
    const key = line ? normalizeLoreName(line.name) : '';
    if (!line || !key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(line);
  }
  return out;
}

/** 校验时丢掉或改动的一行，写进日志（第 2 条）。 */
export interface LoreLineIssue {
  name: string;
  why: string;
}

/**
 * 定稿与单独记设定写进「设定」一节之前的校验，**不调模型**：
 *
 * - 名字（已有条目时它的标题或任一关键词）必须**逐字出现在正文里**，否则整行丢——「设定」一节是名录的
 *   唯一来源，模型编出来的名字会变成一条凭空的「未建条目」；
 * - 是角色卡上的人（名字或别名）就丢：人不是设定；
 * - 认得出已有条目的，名字换成条目的标题、分类换成条目所在的目录（已建条目以实际目录为准）；
 * - 说明要在正文里找得到依据（与连续性事实同一套 `attachEvidence`），找不到就清空说明、留下名字；
 * - 最多 {@link LORE_LINE_LIMITS}.lines 行。
 */
export function verifyLoreLines(
  lines: readonly LoreLine[],
  content: string,
  known: { entries: readonly LoreEntry[]; people: readonly string[] }
): { lines: LoreLine[]; dropped: LoreLineIssue[]; cleared: LoreLineIssue[] } {
  const lookup = createLoreLookup(known.entries);
  const people = new Set(known.people.map(normalizeLoreName).filter(Boolean));
  const kept: LoreLine[] = [];
  const seen = new Set<string>();
  const dropped: LoreLineIssue[] = [];
  const cleared: LoreLineIssue[] = [];
  for (const raw of lines) {
    const line = clipLine(raw);
    const key = normalizeLoreName(line.name);
    if (!key) {
      continue;
    }
    if (people.has(key)) {
      dropped.push({ name: line.name, why: '是角色卡上的人' });
      continue;
    }
    const entry = lookup.find(line.name);
    const words = entry ? [line.name, entry.title, ...entry.keywords] : [line.name];
    if (!words.some((w) => w.trim() && content.includes(w.trim()))) {
      dropped.push({ name: line.name, why: '正文里没有这个名字' });
      continue;
    }
    const name = entry?.title ?? line.name;
    const dedupe = normalizeLoreName(name);
    if (seen.has(dedupe)) {
      continue;
    }
    let note = line.note;
    if (note && attachEvidence([note], content, words).facts.length === 0) {
      cleared.push({ name, why: `说明在正文里找不到依据：${note}` });
      note = '';
    }
    if (kept.length >= LORE_LINE_LIMITS.lines) {
      dropped.push({ name, why: `超过 ${LORE_LINE_LIMITS.lines} 行` });
      continue;
    }
    seen.add(dedupe);
    kept.push({ name, category: entry ? entry.category : line.category, note });
  }
  return { lines: kept, dropped, cleared };
}
