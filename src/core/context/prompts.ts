/**
 * 提示词：只保留两套——单章正文生成（`write`）与自由讨论（`discuss`）。
 *
 * 完整保留 v0.4.2 升级后的 `ANTI_AI_RULES`、四项物理白描法、年代用词规则与硬规则。
 */
import { CreationTarget, WriteMode } from '../model/pipeline';
import { SIMILE_LIMIT, SIMILE_WORDS } from '../model/manuscriptCheck';
import { sectionItems } from '../model/plotFile';
import { BookConfig, NARRATIVE_POV_LABEL } from '../model/settingFile';
import { NovelConfig } from '../model/types';
import type { ContextMode } from './types';

export interface PromptFacts {
  target?: CreationTarget;
  targetWords?: number;
  book?: BookConfig;
  no?: number;
  plot?: { keyEvents?: string };
  ask?: string;
  writeMode?: WriteMode;
  written?: number;
  notYet?: { name: string; no: number }[];
  banned?: string[];
}

const ERA_RULE =
  '用词贴合故事的年代与世界观：古代、民国、架空世界不用现代医学、心理学、网络与科技术语' +
  '（如 PTSD、抑郁症、多巴胺、CPU），换成那个年代的人会说的话（如「惊悸」「心病」）。';

/** 去 AI 味的禁令（v0.4.2 升级版：含四项物理白描法、禁分号对称排比、禁免责说明段与评书油滑俗语）。 */
export const ANTI_AI_RULES: readonly string[] = [
  '禁止段尾总结句（如「他知道，这一切才刚刚开始」「命运的齿轮开始转动」）',
  `${SIMILE_WORDS.map((w) => `「${w}」`).join('')}全章合计不超过 ${SIMILE_LIMIT} 次`,
  '对话必须区分角色语气：不同角色的说话方式必须有辨识度',
  '禁止在结尾添加与正文无关的哲理感悟或旁白总结',
  '画面靠光线、声音、距离和人物手上的具体动作立起来，少用「像……一样」「像……似的」「像……般」凑比喻',
  '禁止用分号写工整的对称排比句（如「A 要是……；可 B 真要……」），两难与思量用自然短长句顺着写',
  '禁止替作者写免责说明段（一段心理里连答三四个设定漏洞），也不用评书或市井油滑俗语（「唱的哪出」「起什么幺蛾子」「掉馅饼」）冒充接地气',
];

const DIALOGUE_RULE =
  '多让人物开口：能用对白推进的场面就写成对白——交代、试探、对峙、讨价还价都让人物自己说，不由叙述者转述；带对白的段落大约占三成。';

function isFirstChapter(facts: PromptFacts): boolean {
  return facts.no === 1;
}

export function buildSystemPrompt(mode: ContextMode, config: Pick<NovelConfig, 'temperature'>, facts: PromptFacts = {}): string {
  if (mode === 'write') {
    return manuscriptSystemPrompt(config, facts);
  }
  return [
    '你是一位经验丰富的中文长篇小说写作搭档，正在与作者自由讨论这部小说。',
    '',
    '原则：',
    '- 尊重作者已经写下的设定、角色与正文事实，不擅自推翻或编造未确立的设定。',
    '- 用自然、简洁、直击要点的中文交流；需要时可给出具体方案、场面拆解或对白示例，但不擅自输出整章成稿或冒充已经修改了文件。',
    `- ${ERA_RULE}`,
  ].join('\n');
}

function manuscriptSystemPrompt(config: Pick<NovelConfig, 'temperature'>, facts: PromptFacts): string {
  const first = isFirstChapter(facts);
  const words = facts.targetWords;
  const pov = facts.book?.pov ? NARRATIVE_POV_LABEL[facts.book.pov] : undefined;
  const rules = [
    '1. 严格贴合已给出的文风指南与上文语气，读者应当感觉不到换人执笔。',
    '2. 人物的性格、称谓、说话习惯必须与角色设定一致，不得凭空改变人物关系或已确立的设定。',
    '3. 完整落实本章细纲里的每一个关键事件，按顺序推进，写成有场景、有对白的成稿。',
    first
      ? '4. 不要用长篇大论介绍世界观，设定只在情节需要时通过动作与对话带出来。'
      : '4. 不要复述前情，不要写「上回说到」，直接从上一章结尾的情境自然接续。',
    '5. 只输出正文。不要输出章节标题、小标题、分隔线、创作说明、字数统计或任何元信息，也不要用 Markdown 符号（* 、# 之类）。',
    '6. 按本章细纲约定的结束状态收束（看点里写的章末悬念落在结尾）；不在结尾做总结陈词，不擅自新增高潮、突发变故或后续章节的事件。',
    `7. ${ERA_RULE}`,
    ...(words ? [`8. 篇幅约 ${words} 字，不必精确。`] : []),
  ];
  return [
    first
      ? '你是一位经验丰富的中文长篇小说作者，正在为一部新作写第一章。尊重作者事实，通过具体场景、动作和有区分度的对话推进因果，不输出思考过程或元话术。'
      : '你是一位经验丰富的中文长篇小说作者，正在为一部连载作品写新的一章。保持长篇连续性，通过角色主动选择、阻力和代价推进本章，不输出思考过程或元话术。',
    '',
    '硬性要求：',
    ...rules,
    '',
    '【不可偏离的作者事实】',
    '故事架构、小说配置与角色卡里作者明确写下的设定是不可改写的事实源：不得删除、弱化、反转或用类型惯例替换；本章暂不展开的事实也不得写出相反的内容。',
    '',
    '【文风适用边界】',
    '- 文风仅用于选择表达方式，不是新增事实或事件要求，无需逐条强行兑现。',
    '- 作者明确的事实与要求、实际前文、本章关键因果和本章篇幅优先。不得用文风改写这些内容，也不要只为兑现文风去增加场景、动作或事件。',
    '',
    '【格式】',
    '- 所有对话使用中文双引号，不写剧本式对白。',
    '- 段落与段落之间空一行，不要把多个段落挤成一大块。',
    '- 一次写不到目标字数时停在自然段落末尾，不要写「继续生成」「未完待续」之类的提示。',
    ...(pov ? [`- 叙事视角：${pov}。不写视角人物不可能知道或看见的事。`] : []),
    '',
    '【AI 味反制——以下模式严禁出现】',
    ...ANTI_AI_RULES.map((r) => `- ${r}`),
    '',
    `叙事语言：简体中文。温度设定 ${config.temperature}，请在保持稳定的前提下让文字有生气。`,
  ].join('\n');
}

export function buildOutputContract(mode: ContextMode, facts: PromptFacts = {}): string {
  if (mode === 'discuss') {
    return '请直接回复作者的问题或想法。自由讨论不会修改工程里的任何文件。';
  }
  return manuscriptContract(facts);
}

function manuscriptContract(facts: PromptFacts): string {
  const words = facts.targetWords;
  const continuing = facts.writeMode === 'continue';
  const lines: string[] = [];

  if (continuing) {
    const remaining = words && facts.written !== undefined ? Math.max(0, words - facts.written) : undefined;
    lines.push(
      '请无缝续写当前章节正文（已写的部分见上面「本章已写正文」）。',
      '',
      '【硬性要求】',
      '- 只输出新增正文，不要复述已写内容。',
      '- 从已写正文末尾自然接下去，保持同一场景逻辑或合理转场。',
      remaining !== undefined && remaining > 0
        ? `- 大约再写 ${remaining} 字，不必精确；写不完就停在自然段落末尾。`
        : '- 写到本章细纲约定的结束状态为止；如果一次写不完，停在自然段落末尾。',
      '- 不要输出标题、解释、总结、Markdown、思考过程或「点我继续」。',
      '- 避免重复已写正文中的整句、整段、动作链和意象。',
      `- ${DIALOGUE_RULE}`,
      '- 不提前写后续章节，只完成本章细纲允许的内容；写到本章细纲约定的结束状态就收住，不越过它去写之后的事。'
    );
  } else if (isFirstChapter(facts)) {
    lines.push(
      '请开始创作这本小说的第一章（破冰章）。',
      '',
      '【网文「黄金第一章」创作法则】',
      '1. 开场即高能（黄金三秒）：绝不要用长篇大论介绍世界观。起笔第一句必须直接切入一个动作、一次高压审问、一场追杀或一个极具落差感的现场。',
      '2. 仅当本章细纲明确要求时才展现主角的金手指；不得为满足通用套路擅自新增事件。',
      '3. 视角内推进：通过动作、感官、内心活动和符合当前视角的对话推动剧情；不得仅为展示信息而让角色公开说出只由其私下感知、尚未转述的内容。',
      `4. ${DIALOGUE_RULE}`,
      '5. 落实全局要求，避开其中列出的写作问题。'
    );
  } else {
    lines.push(
      '你正在连载写作最新章节。',
      '',
      '【网文连载更新核心法则】',
      '1. 向前推进：前情提要、摘要和上一章结尾记录的是已经发生的事；本章细纲与后续章节预告里的事都还没有发生。第一段必须从上一章的最终状态之后推进本章的新事件；不得引用、摘要、回放或重演上一章结尾中的句子、动作和意象，也不要场景瞬移或突兀切换视角。',
      '2. 动作驱动：用人物的动作和对白推动剧情，不要写「他们聊了很久」这种概述。',
      `3. 落实本章核心冲突：${words ? `用约 ${words} 字的篇幅，` : ''}踏踏实实地推演完本章目标，避免平淡流水账。`,
      '4. 章节收束：仅落实本章细纲明确要求的悬念或结束状态；未明确要求时自然断章，不得擅自新增高潮、突发变故或后续事件。',
      `5. ${DIALOGUE_RULE}`,
      '6. 落实全局要求，避开其中列出的写作问题；与上文的语气、称谓、时态保持一致。'
    );
  }

  if (words && !continuing) {
    lines.push(
      '',
      '【本章篇幅】',
      `约 ${words} 字，不必精确，也不用数字数：把本章细纲的事件逐个写足、场面写开就行。不要为凑字数增加无关内容。`
    );
  }

  const card = executionCard(facts);
  if (card) {
    lines.push('', card);
  }
  lines.push('', boundaryCard(facts));
  lines.push(
    '',
    continuing
      ? '现在接着写。只输出新增的小说正文。'
      : '现在开始写作。只输出小说正文，不要输出任何标题、序号、解释、总结或「以下是」之类的话。'
  );
  return lines.join('\n');
}

function boundaryCard(facts: PromptFacts): string {
  const lines = ['【本章边界】'];
  const notYet = facts.notYet ?? [];
  if (notYet.length > 0) {
    lines.push(
      `- 本章不出场：${notYet.map((p) => `${p.name}（第 ${p.no} 章才登场）`).join('、')}。后续章节里才登场的人，本章不让他们露面。`
    );
  }
  const words = SIMILE_WORDS.map((w) => `「${w}」`).join('');
  lines.push(`- 比喻词：${words}全章合计不超过 ${SIMILE_LIMIT} 次。`);
  if (facts.banned?.length) {
    lines.push(`- 禁用词：${facts.banned.map((t) => `「${t}」`).join('')}一个都不用，换成这个故事里的人会说的话。`);
  }
  return lines.join('\n');
}

function executionCard(facts: PromptFacts): string | undefined {
  const events = sectionItems(facts.plot?.keyEvents ?? '');
  const items: [string, string | undefined][] = [
    ['必需事件', events.length > 1 ? `\n${events.map((e) => `  - ${e}`).join('\n')}` : events[0]],
    ['作者本章指导', facts.ask?.trim()],
  ];
  const filled = items.filter(([, v]) => v?.trim());
  if (filled.length === 0) {
    return undefined;
  }
  return [
    '【本章执行卡（细纲原文重列）】',
    '以下各项是本章应落实的动作和收束，不是新增事实。请在输出前核对各项已通过正文里的动作或结果落实；后一项动作必须承接正文实际形成的物品持有、人物知情和计划完成状态。',
    ...filled.map(([k, v]) => `- ${k}：${v!}`),
  ].join('\n');
}

export function askHeading(mode: ContextMode, facts: PromptFacts = {}): string {
  if (mode === 'write') {
    return facts.writeMode === 'continue' ? '# 接着写的补充要求' : '# 这一章的补充要求';
  }
  return '# 我想讨论的内容';
}
