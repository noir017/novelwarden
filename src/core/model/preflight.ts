/**
 * 一致性预检（五期）：写第 N 章之前，零调用地查一遍细纲有没有把已经死了的人排进本章。
 *
 * **纯函数，零 import**。取数（细纲、角色卡）在 features/preflight.ts。
 *
 * 移植自 AI-Novel-Writer（GPL-3.0，源自 AI_NovelGenerator）`shared/consistency-preflight.ts` 的
 * `findBlueprintContinuityRisks`（:84-119）那一条规则：终态角色又被排进当前蓝图。上游那句
 * 「Findings are evidence, never a writing prohibition」照用——这里只亮一张卡，作者可以
 * 「仅本次忽略」照写（回忆、幻象、托梦都是正当的安排）。
 *
 * ## 与上游不同的地方（五期计划 §8 ⚑）
 *
 * - **读这个人的处境**：本章之前各章细纲「状态变更」里她那一行（model/castState.ts 现算，卡上不存），
 *   写着「第 K 章之后」这个人在哪、怎么样。**判不出来再读定稿事实**（{@link factTerminal}）：百章实验里
 *   钱执事第 10 章的摘要已记下「尸骨无存」，第 26 章的细纲照样排他出场，预检没拦——他没有卡。
 * - **只信本章之前的处境**：`stateThrough ≥ N` 不判——那个「已死亡」说的可能正是本章或之后发生的事。
 * - **判定按分句、看句首**：上游只认「名字紧挨着死亡 / 身亡 / 牺牲 / 去世」四个词，可处境那一行
 *   写的是这个人自己，通常不带名字，照搬一条都认不出。这里一句以终态说法开头（可带主语与
 *   「已 / 已经 / 于第 k 章 / 被……」前缀）才算——「险些丧命」「假死脱身」「为已死的师父报仇」
 *   开头都不是终态，自然不算。宁可误报一条让作者点一下「仅本次忽略」，也别漏报。
 */

/** 预检要知道的一张卡。 */
export interface PreflightCard {
  name: string;
  aliases: readonly string[];
  /** 此刻处境：本章之前最近一章细纲「状态变更」里她那一行（model/castState.ts）。没提到过是空串。 */
  state: string;
  /** 处境取自第几章的细纲。 */
  stateThrough?: number;
  relPath?: string;
}

/** 一处风险：谁、卡上那一节（或哪一章的定稿事实）怎么写的、写到第几章、是哪一句判出来的。 */
export interface PreflightRisk {
  name: string;
  /** 判出来的那段原文：处境那一行，或那一条连续性事实。 */
  state: string;
  through?: number;
  clause: string;
  relPath?: string;
  /** 从哪儿判出来的。缺席等于 `card`。 */
  source?: 'card' | 'fact';
  /** `source: 'fact'` 时：那条事实是第几章定稿留下的。 */
  chapter?: number;
}

/** 预检要知道的一章定稿事实（只要事实原句）。 */
export interface PreflightFacts {
  no: number;
  relPath?: string;
  statements: readonly string[];
}

const NUM = '[0-9０-９一二三四五六七八九十百千两]+';
/** 句首可以有的前缀：已经、于第 k 章、被确认…… */
const LEAD =
  `(?:早已|已经|已|当场|最终|终于|不幸|被确认(?:为)?|被证实(?:为)?|确认|证实|` +
  `(?:(?:于|在)第?|第)\\s*${NUM}\\s*章(?:中|末|里|时)?)*`;
/** 终态说法。刻意不收单字「死」：死守、死敌、死心、拼死都不是终态。 */
const TERMINAL =
  '(?:死亡|身亡|牺牲|去世|过世|亡故|病逝|病故|遇害|遇难|罹难|阵亡|战死|丧生|丧命|殒命|殒身|毙命|气绝|惨死|' +
  '死了|死去|死于|自尽|自刎|被?处决|被?斩首|被[^，。；,;！!？?]{0,12}?(?:杀|害|刺|毒|打|斩|砍|击|射|烧|勒|吊|处|咬|砸|溺|捅)死|' +
  // 修真、玄幻的说法（百章实验：「钱执事已被大阵吞噬，尸骨无存」没被认出来）。
  '尸骨无存|魂飞魄散|形神俱灭|灰飞烟灭|身死道消|陨落|化作飞灰|化为飞灰|化作枯尸|化为枯尸|' +
  '再无(?:半点|一丝)?生息|没了气息|没有了气息|彻底没了气息)';
/** 「已死」「已经死」：单字「死」只在这两种前缀后面才算。 */
const BARE_DEAD = '(?:早已|已经|已)死(?![守战敌士心罪期对磕撑扛咬拼])';

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 这一节状态说的是不是「这个人已经死了」。返回判出来的那一句（给作者看）；不是终态时 undefined。
 * `names` 是这个人的名字与别名：状态里偶尔会以名字开头（「沈秋已于第五章身亡」）。
 */
export function terminalClause(state: string, names: readonly string[] = []): string | undefined {
  const subjects = ['他', '她', '其', '此人', '本人', ...names.filter((n) => n.trim().length > 0).map(escapeRe)];
  const subject = `(?:${subjects.join('|')})?`;
  // 终态说法后面跟着「的」是在修饰别的东西（「陨落的宗门」「死亡的阴影」），不是这个人死了。
  const re = new RegExp(`^${subject}\\s*${LEAD}\\s*(?:${TERMINAL}|${BARE_DEAD})(?![的之])`, 'u');
  for (const raw of (state ?? '').split(/[，,。；;！!？?\n（）()【】\[\]]/u)) {
    const clause = raw.replace(/^[\s\-*•·:：]+/u, '').trim();
    if (clause && re.test(clause)) {
      return clause;
    }
  }
  return undefined;
}

/**
 * 本章细纲 `characters[]` 里的人已经死了 → 一条风险。先看她的处境（按名字与别名认卡）；
 * 卡上没判出来、或者这个人根本没有卡，再看前面各章定稿留下的连续性事实（{@link factTerminal}）。
 * 一个人只报一条。
 */
export function findPreflightRisks(input: {
  no: number;
  planned: readonly string[];
  cards: readonly PreflightCard[];
  /** 本章之前定稿过的各章的连续性事实。没卡的人、卡上状态没跟上的人，靠它认出来。 */
  facts?: readonly PreflightFacts[];
}): PreflightRisk[] {
  const out: PreflightRisk[] = [];
  const seen = new Set<string>();
  for (const raw of input.planned) {
    const name = raw.trim();
    if (!name) {
      continue;
    }
    const card = input.cards.find((c) => c.name === name || c.aliases.includes(name));
    const who = card?.name ?? name;
    if (seen.has(who)) {
      continue;
    }
    seen.add(who);
    const names = card ? [card.name, ...card.aliases] : [name];
    if (card && (card.stateThrough === undefined || card.stateThrough < input.no)) {
      const clause = terminalClause(card.state, names);
      if (clause) {
        out.push({
          name: card.name,
          state: card.state.trim(),
          ...(card.stateThrough !== undefined ? { through: card.stateThrough } : {}),
          clause,
          ...(card.relPath ? { relPath: card.relPath } : {}),
          source: 'card',
        });
        continue;
      }
    }
    const fact = input.facts ? factTerminal(names, input.facts, input.no) : undefined;
    if (fact) {
      out.push({
        name: who,
        state: fact.statement,
        clause: fact.clause,
        ...(fact.relPath ? { relPath: fact.relPath } : {}),
        source: 'fact',
        chapter: fact.chapter,
      });
    }
  }
  return out;
}

/**
 * 定稿事实里判终态：**这个人做主语的最近一条事实说了算**。由近及远找以名字开头（后面不跟「的」）的
 * 那一句，从它起到这条事实结尾判终态——后面的分句沿用同一个主语（「钱执事已被大阵吞噬，尸骨无存」）。
 * 最近那条说他还在活动（假死、复活、托梦里现身之后又写了他在做事），就不算。
 */
export function factTerminal(
  names: readonly string[],
  chapters: readonly PreflightFacts[],
  beforeNo: number
): { clause: string; statement: string; chapter: number; relPath?: string } | undefined {
  const keys = names.map((n) => n.trim()).filter((n) => n.length >= 2);
  if (keys.length === 0) {
    return undefined;
  }
  const ordered = chapters.filter((c) => c.no < beforeNo).slice().sort((a, b) => b.no - a.no);
  for (const ch of ordered) {
    for (const statement of [...ch.statements].reverse()) {
      const start = subjectStart(statement, keys);
      if (start === undefined) {
        continue;
      }
      const clause = terminalClause(statement.slice(start), keys);
      return clause ? { clause, statement: statement.trim(), chapter: ch.no, ...(ch.relPath ? { relPath: ch.relPath } : {}) } : undefined;
    }
  }
  return undefined;
}

/** 名字在哪个分句的句首做主语（后面不跟「的」）。没有就 undefined。 */
function subjectStart(statement: string, names: readonly string[]): number | undefined {
  const re = /[，,。；;！!？?\n（）()【】[\]]/gu;
  const starts = [0];
  for (const m of statement.matchAll(re)) {
    starts.push((m.index ?? 0) + 1);
  }
  for (const at of starts) {
    const rest = statement.slice(at).replace(/^[\s\-*•·:：]+/u, '');
    const offset = statement.length - at - rest.length;
    for (const n of names) {
      if (rest.startsWith(n) && !rest.slice(n.length).startsWith('的')) {
        return at + offset;
      }
    }
  }
  return undefined;
}

/** 「沈秋的处境（第 5 章之后）写着『已死亡』，本章细纲仍安排他出场。」卡片与日志共用。 */
export function describeRisk(r: PreflightRisk): string {
  if (r.source === 'fact') {
    return `${r.name}在第 ${r.chapter} 章同步下来的事实里写着「${r.clause}」，本章细纲仍安排这个人出场`;
  }
  const when = r.through === undefined ? '' : `（第 ${r.through} 章之后）`;
  return `${r.name}的处境${when}写着「${r.clause}」，本章细纲仍安排这个人出场`;
}

/**
 * 按细纲里记下的永久放行（`preflightOk`，五期补遗 §2）分开：作者说过「这一章里他出场是刻意的」那几个人
 * 不再算风险，单独列出来（写章卡片的说明里说一句「按你记下的安排放行」）。按卡上的名字认。
 */
export function splitExempt(
  risks: readonly PreflightRisk[],
  exempt: readonly { name: string; reason: string }[]
): { risks: PreflightRisk[]; exempted: { risk: PreflightRisk; reason: string }[] } {
  const out: PreflightRisk[] = [];
  const exempted: { risk: PreflightRisk; reason: string }[] = [];
  for (const risk of risks) {
    const hit = exempt.find((e) => e.name === risk.name);
    if (hit) {
      exempted.push({ risk, reason: hit.reason });
    } else {
      out.push(risk);
    }
  }
  return { risks: out, exempted };
}

/** 「沈秋：按你记下的安排放行（回忆里的一场）」。 */
export function describeExempted(e: { risk: PreflightRisk; reason: string }): string {
  return `一致性预检：${e.risk.name}按你记下的安排放行（${e.reason || '没写理由'}）。要撤销，删掉这一章细纲 preflightOk 里那一行`;
}

/** 卡片上跟在警告后面的那一句建议（上游 suggestion 的说法）。 */
export const PREFLIGHT_SUGGESTION = '调整细纲的出场角色，或者这本来就是回忆、幻象、托梦一类的刻意安排——那就仅本次忽略，照写。';
