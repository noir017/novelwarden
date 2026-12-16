/**
 * 按章切片（model/slice.ts）的夹具：一本写到第 5 章（都同步过）、第 6 章只有计划的书，角色卡与设定条目都是新格式。
 *
 * | 东西 | 要点 |
 * |---|---|
 * | 林昭的卡 | 底稿「人物关系」有一行写着「第 5 章」；「变化」：第 2 章刀疤、第 4 章身份〔替换〕、第 5 章人物关系〔替换〕与沈氏；
 * |          | 暗设三条：〈名册上的人〉（第 3 章同步过「收」）、〈令牌的来历〉（第 6 章计划收）、一条没挂伏笔的 |
 * | 青崖镇 | 「变化」第 4 章封镇；暗设〈名册上的人〉；第 6 章细纲「设定」点名它 |
 * | 后山 | 「变化」里一行认不出、暗设挂了叙事线里没有的伏笔（`check` 要报） |
 * | 主线 | 伏笔〈名册上的人〉〈令牌的来历〉 |
 *
 * 同步过的细纲 `sourceHash` 与正文的 `contentHash` 用同一个 `hash` 算（`model/fs.ts`）。
 */
const { loadModule } = require('./load');

const { hash } = loadModule('src/core/model/fs.ts');

const CHAPTERS = {
  1: ['入镇', '雨下了三天。林昭背着藤箱进了青崖镇。'],
  2: ['交手', '后巷里刀光一闪，林昭的左臂留下了一道口子。'],
  3: ['点破', '沈氏放下茶盏：「你就是名册上的人。」林昭没有否认。'],
  4: ['入宗', '青云宗的长老收下了林昭。镇子从这天起封了。'],
  5: ['结盟', '天亮之前，林昭与沈氏在渡口说定了，从此同路。'],
};

/** 林昭的卡里写着的几样（测试按它断言）。 */
const LIN = {
  SCAR: '左臂留下一道刀疤',
  SECT: '青云宗弟子',
  ALLY: '与沈氏：结盟',
  FEUD: '与守卫：第 5 章结仇',
  REVEALED: '他就是名册上的人',
  PLANNED: '令牌是宗主给的',
  SECRET: '他母亲还活着',
};

const CARD = [
  '---',
  'name: 林昭',
  'aliases: [阿昭]',
  'tags: [主角]',
  '---',
  '',
  '# 林昭',
  '',
  '## 身份',
  '',
  '外来者。',
  '',
  '## 外貌',
  '',
  '背一只旧藤箱。',
  '',
  '## 人物关系',
  '',
  '- 与沈氏：客栈初遇，彼此试探',
  `- ${LIN.FEUD}`,
  '',
  '## 变化',
  '',
  `- 第 2 章 · 外貌：${LIN.SCAR}`,
  `- 第 4 章 · 身份〔替换〕：${LIN.SECT}`,
  `- 第 5 章 · 人物关系〔替换〕：${LIN.ALLY}`,
  '',
  '## 暗设',
  '',
  `- 〈名册上的人〉${LIN.REVEALED}`,
  `- 〈令牌的来历〉${LIN.PLANNED}`,
  `- ${LIN.SECRET}`,
  '',
].join('\n');

const TOWN = [
  '---',
  'title: 青崖镇',
  'keywords: [青崖]',
  'brief: 偏僻小镇',
  '---',
  '',
  '# 青崖镇',
  '',
  '## 概要',
  '',
  '偏僻小镇，镇口设卡。',
  '',
  '## 变化',
  '',
  '- 第 4 章 · 概要：封镇了',
  '',
  '## 暗设',
  '',
  '- 〈名册上的人〉镇长烧了名册',
  '',
].join('\n');

const HILL = [
  '---',
  'title: 后山',
  'keywords: [后山]',
  '---',
  '',
  '# 后山',
  '',
  '## 概要',
  '',
  '禁地。',
  '',
  '## 变化',
  '',
  '- 后来封山了',
  '',
  '## 暗设',
  '',
  '- 〈不存在的伏笔〉山里有墓',
  '',
].join('\n');

function plotText(no, title, { synced, text, cast, threads, lore }) {
  const fm = [`no: ${no}`, `title: ${title}`, 'targetWords: 100'];
  if (synced) {
    fm.push(`sourceHash: ${hash(text.trim())}`, `cast: [${cast.join(', ')}]`);
  }
  const body = [`# 第${no}章 ${title}`, '', '## 梗概', '', `${title}。`, '', '## 出场人物', '', cast.join('、'), '', '## 关键事件', '', `- ${title}`];
  if (threads) {
    body.push('', '## 叙事线', '', threads);
  }
  if (lore) {
    body.push('', '## 设定', '', lore);
  }
  return `---\n${fm.join('\n')}\n---\n\n${body.join('\n')}\n`;
}

/**
 * 往一个初始化过的临时工程（`makeTempProject`）里写这本书。
 * @param {{ write: (rel: string, text: string) => void, project: { invalidate: () => void } }} t
 */
function writeSliceNovel(t) {
  t.write('.novelwarden/characters/林昭.md', CARD);
  t.write('.novelwarden/characters/沈氏.md', '---\nname: 沈氏\ntags: []\n---\n\n# 沈氏\n\n## 身份\n\n客栈老板娘。\n');
  t.write('.novelwarden/lore/地域/青崖镇.md', TOWN);
  t.write('.novelwarden/lore/后山.md', HILL);
  t.write(
    '.novelwarden/threads/主线.md',
    '---\nkind: 主线\norigin: 计划\n---\n\n# 主线\n\n## 意图\n\n查清那场火。\n\n## 伏笔\n\n- 名册上的人：林昭的真实身份\n- 令牌的来历：残缺令牌从哪来\n'
  );
  for (const [no, [title, text]] of Object.entries(CHAPTERS)) {
    t.write(`chapters/00${no}-${title}.txt`, text);
    const threads = no === '3' ? '- 收〈名册上的人〉：沈氏点破林昭身份 〔证据：「你就是名册上的人」〕' : '无';
    t.write(`.novelwarden/summaries/00${no}-${title}.md`, plotText(Number(no), title, { synced: true, text, cast: ['林昭', '沈氏'], threads }));
  }
  t.write(
    '.novelwarden/summaries/006-回镇.md',
    plotText(6, '回镇', {
      synced: false,
      cast: ['林昭'],
      threads: '- 收〈令牌的来历〉：林昭说出令牌的来历',
      lore: '- 青崖镇〔地域〕：林昭回到青崖镇',
    })
  );
  t.project.invalidate();
}

module.exports = { writeSliceNovel, LIN, CHAPTERS };
