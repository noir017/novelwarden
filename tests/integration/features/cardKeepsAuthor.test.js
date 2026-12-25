/**
 * 更新一张已有的角色卡：机器只换它改了的字段与小节，作者自己加在卡上的一个字不丢（第 3 条）。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 自己加的 frontmatter 字段、`#` 备注、认不出的行、块状数组写法都在 | 整张重渲染只写认识的几个字段，别的悄悄没了 |
 * | 自己加的小节、节里夹的 `### 小标题`、第一个小节之前的话都在 | 同上；「全部直接采纳」不经对比，作者根本看不到少了什么 |
 * | 模型没改的小节连空行与换行符都不动；没有的小节不补「（待补充）」 | 对比里只剩真正改了的 |
 * | 模型漏写、写「无」的那几节照留作者写的，不换成「（待补充）」 | 每批只看得见几章正文，没提到不等于没有 |
 * | 「提取角色」对已有卡的更新同样 | 两条路写的是同一种文件 |
 */
const { describe, test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { installFakeProvider, makeSettings } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

const LIN = '.novelwarden/characters/林昭.md';

/** 作者手排过的一张卡。`identity` 是「身份」一节的正文，`machine` 是机器写进 frontmatter 的那几行。 */
const cardText = (identity, machine = '') => `---
# 配音定了再改
voice: 低沉
aliases:
  - 阿昭
  - 林三
生日：三月初三
${machine}---

写在最前面的话：这个人以后要死。

## 身份

${identity}

### 童年

作者自己加的一段。

## 性格


寡言

## 口头禅

「再说。」

## 暗设

- 他是青崖派的卧底

# 参考

某演员。
`;

let bundle;
let h;
let fake;
let t;
let project;

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    registry: './src/core/llm/registry.ts',
    characterCard: './src/core/features/characterCard.ts',
    characters: './src/core/features/characters.ts',
    db: './src/core/runtime/db.ts',
  });
  h = makeFakeHost({ supportsVscodeLm: true, settings: makeSettings({ contextWindow: 100000 }) });
  bundle.host.initHost(h.host);
  fake = installFakeProvider(bundle.registry, {});
  t = await makeTempProject(bundle.project, { prefix: 'card-keeps-author', title: '作者自己加的' });
  project = t.project;
  for (const no of [1, 2]) {
    t.write(`chapters/00${no}-第${no}章.md`, `# 第${no}章\n\n林昭走进停舟客栈，坐下喝酒。\n`);
    t.write(
      `.novelwarden/summaries/00${no}-第${no}章.md`,
      `---\nsourceHash: x\ncast: [林昭]\n---\n\n## 梗概\n\n略。\n`
    );
  }
});

after(() => {
  if (t) cleanup(t.dir, bundle && bundle.db);
});

beforeEach(() => {
  h.expect();
  h.setReviewVerdict('apply');
  project.invalidate();
});

describe('更新角色卡', () => {
  const update = async (over = {}) => {
    fake.reset([JSON.stringify({ aliases: [], tags: [], 身份: '停舟客栈的常客', 性格: '寡言', ...over })]);
    h.expect('全部直接采纳并开始');
    await bundle.characterCard.updateAllCharacterCards(project, 'full');
    assert.equal(fake.calls.length, 1);
    return t.read(LIN);
  };
  const MACHINE = 'firstAppear: 1\nlastSeen: 2\nappearsIn: [1, 2]\nupdatedThrough: 2\nbaseThrough: 2\n';

  test('只换「身份」与机器记的几个字段，别的一个字不动', async () => {
    t.write(LIN, cardText('旧身份'));
    assert.equal(await update(), cardText('停舟客栈的常客', MACHINE));
  });

  test('Windows 换行的卡同样', async () => {
    t.write(LIN, cardText('旧身份').replace(/\n/g, '\r\n'));
    assert.equal(await update(), cardText('停舟客栈的常客', MACHINE).replace(/\n/g, '\r\n'));
  });

  test('模型新写出来的小节插在标准位置，新别名并进来', async () => {
    t.write(LIN, cardText('旧身份'));
    const text = await update({ aliases: ['林三爷'], 外貌: '左眉有疤' });
    assert.match(text, /作者自己加的一段。\n\n## 外貌\n\n左眉有疤\n\n## 性格\n/);
    assert.match(text, /\naliases: \[阿昭, 林三, 林三爷\]\n生日：三月初三\n/);
  });

  /** 五节底稿都写过的一张卡；`base` 换掉其中几节。 */
  const fullCard = (base = {}) =>
    [
      ['身份', '旧身份'],
      ['外貌', '左眉有疤，常年一身青衫'],
      ['性格', '寡言'],
      ['语言习惯', '说话只说半句'],
      ['人物关系', '- 与沈氏：客栈初遇'],
    ]
      .map(([key, text]) => `## ${key}\n\n${base[key] ?? text}\n`)
      .join('\n');

  for (const [name, gap] of [
    ['漏写', {}],
    ['写成空的', { 外貌: '', 语言习惯: '  ', 人物关系: [] }],
    ['写「无」', { 外貌: '无', 语言习惯: '（无）', 人物关系: ['无'] }],
    ['写「（待补充）」', { 外貌: '（待补充）', 语言习惯: '（待补充）', 人物关系: '（待补充）' }],
  ]) {
    test(`模型把外貌、语言习惯、人物关系${name}：作者写的照留，只换真写了的那一节`, async () => {
      t.write(LIN, `---\ntags: [主角]\n---\n\n${fullCard()}`);
      assert.equal(await update(gap), `---\ntags: [主角]\n${MACHINE}---\n\n${fullCard({ 身份: '停舟客栈的常客' })}`);
    });
  }

  test('五节一节没变、只是漏写了几节：不算改了底稿，不记 baseThrough', async () => {
    t.write(LIN, `---\ntags: [主角]\n---\n\n${fullCard({ 身份: '停舟客栈的常客' })}`);
    assert.doesNotMatch(await update(), /baseThrough/);
  });

  test('没有 frontmatter 的手写卡：补上机器的字段，正文照留', async () => {
    t.write(LIN, '## 身份\n\n旧身份\n\n## 口头禅\n\n「再说。」\n');
    assert.equal(await update({ 性格: '' }), `---\n${MACHINE}---\n\n## 身份\n\n停舟客栈的常客\n\n## 口头禅\n\n「再说。」\n`);
  });
});

test('提取角色：对已有卡的更新也只换改了的地方', async () => {
  t.write(LIN, cardText('旧身份'));
  fake.reset([JSON.stringify([{ name: '林昭', aliases: [], tags: ['主角'], 身份: '停舟客栈的常客' }])]);
  h.expect('1', '开始提取', '逐个对比');
  await bundle.characters.extractCharacters(project);
  assert.equal(
    t.read(LIN),
    cardText('停舟客栈的常客', 'tags: [主角]\nfirstAppear: 1\nlastSeen: 1\nappearsIn: [1]\nupdatedThrough: 1\nbaseThrough: 1\n')
  );
});
