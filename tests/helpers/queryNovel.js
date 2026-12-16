/**
 * 只读查询工具（`brief` / `check` / `impact`）与它们的聚合层共用的小说夹具：一本写到第 6 章、计划到第 10 章的书。
 *
 * | 章 | 状态 | 要点 |
 * |---|---|---|
 * | 1–5 | 已同步 | 林昭、沈青；第 2 章埋〈玉佩的来历〉；第 3 章「设定」点名青玉佩；第 4 章林昭左臂受伤；连续性事实 |
 * | 6 | 正文写了、没同步 | 细纲还是计划（林昭、沈青） |
 * | 7 | 只有计划细纲 | 沈秋第一次排进细纲；计划收〈玉佩的来历〉；点名青玉佩 |
 * | 8 | 不存在（跳号） | |
 * | 9 | 只有计划细纲 | 林昭的下一次状态变更；陈老爷第一次排进细纲 |
 *
 * 另有：主线「夺牌」（主线，伏笔〈玉佩的来历〉）、支线「旧案」（第 1 章推进后再没动 → 断线）、角色卡林昭（主角、底稿含到第 8 章 → 底稿提醒）、
 * 沈青、沈秋；设定青玉佩（底稿含到第 7 章 → 底稿提醒）；style.md 禁用词「能量」；敏感词表「赌博 => 博戏」；config 的历法与起点。
 *
 * 同步过的细纲 `sourceHash` 与正文的 `contentHash` 用同一个 `hash` 算（`model/fs.ts`），对得上才算已同步。
 */
const { loadModule } = require('./load');

const { hash } = loadModule('src/core/model/fs.ts');

const CHAPTERS = {
  1: ['入镇', '雨下了三天。林昭背着藤箱进了青崖镇。镇口的守卫看了他一眼，放他过去。'],
  2: ['客栈', '客栈里人不多。沈青坐在窗边擦剑。林昭腰间的玉佩露了一角，青色，雕着半只鹤。'],
  3: ['夜谈', '夜里沈青来敲门。她问起那块玉佩，林昭没答。窗外有人影一闪。'],
  4: ['交手', '两人在后巷交手。林昭的左臂被划了一刀，血顺着左臂往下淌。沈青收了剑。'],
  5: ['结盟', '天亮之前，两人在渡口说定了：一起去找当年的名册。沈青说她认得路。'],
  6: ['渡江', '船到江心起了雾。林昭按着左臂的伤，看着沈青站在船头。雾里什么都看不清。'],
};

function plotText(no, title, { synced, chapterText, cast, sections, extra = {} }) {
  const fm = [`no: ${no}`, `title: ${title}`, 'targetWords: 100'];
  if (synced) {
    fm.push(`sourceHash: ${hash(chapterText.trim())}`);
    fm.push(`cast: [${cast.join(', ')}]`);
  }
  const body = [
    `# 第${no}章 ${title}`,
    '',
    '## 梗概',
    '',
    sections.梗概 ?? `${title}。`,
    '',
    '## 出场人物',
    '',
    cast.join('、'),
    '',
    '## 时间地点',
    '',
    sections.时间地点 ?? '青崖镇',
    '',
    '## 关键事件',
    '',
    sections.关键事件 ?? `- ${title}`,
    '',
    '## 看点',
    '',
    sections.看点 ?? '- 钩子：后面还有事',
    '',
    '## 状态变更',
    '',
    sections.状态变更 ?? '无',
    '',
    '## 连续性事实',
    '',
    sections.连续性事实 ?? '（待补充）',
  ];
  for (const [key, value] of Object.entries(extra)) {
    body.push('', `## ${key}`, '', value);
  }
  return `---\n${fm.join('\n')}\n---\n\n${body.join('\n')}\n`;
}

/**
 * 往一个初始化过的临时工程（`makeTempProject`）里写这本书。
 * @param {{ write: (rel: string, text: string) => void }} t
 * @param {{ project: { invalidate: () => void } }} [p]
 */
function writeQueryNovel(t, p) {
  t.write(
    '.novelwarden/config.md',
    '---\ngenre: 武侠\nsubGenre: 悬疑\naudience: 出版\nwordsPerChapter: 100\ncalendar: 简单历\nstart: 大衍三年三月初七\n---\n\n# 小说配置\n\n## 一句话\n\n一块玉佩。\n\n## 全局要求\n\n- 不要写内心独白。\n'
  );
  t.write('.novelwarden/style.md', '# 文风\n\n## 禁用词表\n\n- 「能量」\n');
  t.write('.novelwarden/sensitive.txt', '赌博 => 博戏\n');

  t.write('.novelwarden/characters/林昭.md', '---\nname: 林昭\naliases: [阿昭]\ntags: [主角]\nupdatedThrough: 8\nbaseThrough: 8\n---\n\n# 林昭\n\n## 身份\n\n外来者。\n\n## 暗设\n\n其实是沈家旧部之子。\n');
  t.write('.novelwarden/characters/沈青.md', '---\nname: 沈青\naliases: []\ntags: []\n---\n\n# 沈青\n\n## 身份\n\n剑客。和林昭同路。\n');
  t.write('.novelwarden/characters/沈秋.md', '---\nname: 沈秋\naliases: [秋娘]\ntags: []\n---\n\n# 沈秋\n\n## 身份\n\n沈青的姐姐。\n');
  t.write('.novelwarden/lore/青玉佩.md', '---\ntitle: 青玉佩\nkeywords: [玉佩]\nbrief: 雕着半只鹤的青色玉佩\nupdatedThrough: 7\nbaseThrough: 7\n---\n\n# 青玉佩\n\n## 概要\n\n雕着半只鹤。\n\n## 暗设\n\n是沈家的信物。\n');
  t.write('.novelwarden/threads/夺牌.md', '---\nkind: 主线\norigin: 计划\n---\n\n# 夺牌\n\n## 意图\n\n林昭找回名册。\n\n## 伏笔\n\n- 玉佩的来历：青玉佩是沈家旧物\n');
  t.write('.novelwarden/threads/旧案.md', '---\nkind: 支线\norigin: 计划\n---\n\n# 旧案\n\n## 意图\n\n七年前的火。\n');

  const synced = (no, cast, sections, extra) => {
    const [title, text] = CHAPTERS[no];
    t.write(`chapters/00${no}-${title}.txt`, text);
    t.write(
      `.novelwarden/summaries/00${no}-${title}.md`,
      plotText(no, title, { synced: true, chapterText: text, cast, sections, extra })
    );
  };
  synced(1, ['林昭'], { 状态变更: '- 林昭：进了青崖镇', 连续性事实: '- 林昭背着藤箱进镇 〔证据：「林昭背着藤箱进了青崖镇」〕' }, {
    叙事线: '- 旧案 · 推进：守卫多看了林昭一眼 〔证据：「镇口的守卫看了他一眼」〕',
    故事时间: '第 1 天，清晨 → 傍晚',
  });
  synced(2, ['林昭', '沈青'], { 状态变更: '- 沈青：注意到林昭的玉佩', 连续性事实: '- 林昭的玉佩是青色的，雕着半只鹤 〔证据：「青色，雕着半只鹤」〕' }, {
    叙事线: '- 埋〈玉佩的来历〉：玉佩露了一角 〔证据：「林昭腰间的玉佩露了一角」〕\n- 夺牌 · 推进：两人在客栈相遇 〔证据：「沈青坐在窗边擦剑」〕',
    设定: '- 青玉佩〔器物〕：青色，雕着半只鹤',
    故事时间: '+1 天，午后',
  });
  synced(3, ['林昭', '沈青'], { 状态变更: '- 沈青：怀疑林昭的来历', 连续性事实: '- 沈青问起玉佩，林昭没答 〔证据：「她问起那块玉佩，林昭没答」〕' }, {
    叙事线: '- 夺牌 · 推进：沈青夜访 〔证据：「夜里沈青来敲门」〕',
    设定: '- 青玉佩〔器物〕',
    故事时间: '同一天，夜里',
  });
  synced(4, ['林昭', '沈青'], { 状态变更: '- 林昭：左臂受伤未愈', 连续性事实: '- 林昭左臂被划伤 〔证据：「血顺着左臂往下淌」〕' }, {
    叙事线: '- 夺牌 · 关系：两人交手后互相试探 〔证据：「沈青收了剑」〕',
    故事时间: '+1 天，凌晨',
  });
  synced(5, ['林昭', '沈青'], { 状态变更: '- 林昭：与沈青结盟\n- 沈青：与林昭结盟', 连续性事实: '- 两人约定去找名册 〔证据：「一起去找当年的名册」〕' }, {
    叙事线: '- 夺牌 · 推进：渡口结盟 〔证据：「两人在渡口说定了」〕',
    故事时间: '同一天，黎明',
  });

  // 第 6 章：正文写了，细纲还是计划（没同步）。
  const [t6, x6] = CHAPTERS[6];
  t.write(`chapters/006-${t6}.txt`, x6);
  t.write(
    `.novelwarden/summaries/006-${t6}.md`,
    plotText(6, t6, { synced: false, cast: ['林昭', '沈青'], sections: { 状态变更: '- 林昭：上了渡船，伤口发炎' } })
  );
  // 第 7 章：只有计划。
  t.write(
    '.novelwarden/summaries/007-沈家.md',
    plotText(7, '沈家', {
      synced: false,
      cast: ['林昭', '沈青', '沈秋'],
      sections: { 关键事件: '- 到了沈家老宅\n- 沈秋认出玉佩' },
      extra: { 叙事线: '- 收〈玉佩的来历〉：沈秋认出玉佩是沈家旧物\n- 夺牌 · 推进：进了沈家老宅', 设定: '- 青玉佩〔器物〕：沈秋认得它' },
    })
  );
  // 第 9 章：只有计划（第 8 章不存在）。
  t.write(
    '.novelwarden/summaries/009-火场.md',
    plotText(9, '火场', {
      synced: false,
      cast: ['林昭', '陈老爷'],
      sections: { 关键事件: '- 林昭回到火场\n- 陈老爷现身', 状态变更: '- 林昭：伤好了，独自回到火场' },
    })
  );
  if (p && p.project) {
    p.project.invalidate();
  }
}

module.exports = { writeQueryNovel, QUERY_CHAPTERS: CHAPTERS };
