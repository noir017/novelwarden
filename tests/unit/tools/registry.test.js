/**
 * `tools/registry.ts` + `tools/schema.ts`：注册表怎么把 `ToolDef[]` 变成能发出去
 * 的 `ToolSpec[]`，以及它拒收什么。
 *
 * 模型只看得见 `description` 与 `parameters`，所以这里钉的是**写法**而不是
 * 转换本身（那是十行）。四件事各有一批断言：
 *
 * 1. **schema 合法**——名字合规、不重、必填字段在 properties 里；
 * 2. **参数扁平**——嵌套对象直接拒，那是模型最容易填错的地方；只放行元素全是标量字段的对象数组；
 * 3. **描述不空**——没有描述的工具/参数模型只能瞎猜；
 * 4. **`invoke` 绝不抛**——认不出的名字、工具自己炸掉，都变成一条模型读得懂的
 *    结果。一个工具炸掉不该带走整轮对话。
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const reg = loadModule('src/core/tools/registry.ts');
const schema = loadModule('src/core/tools/schema.ts');

/** 注册表要一份环境，但这一组用例一个工具都不真跑，给个空壳就够。 */
const ENV = { project: undefined, workspace: undefined, drafts: undefined, sessionId: 's1' };

/** 一条最小可用的定义。各用例改其中一处。 */
function def(extra = {}) {
  return {
    name: 'read',
    description: '读一份文件',
    parameters: schema.objectSchema({ path: schema.str('工程内相对路径') }, ['path']),
    run: async () => ({ text: '' }),
    ...extra,
  };
}

const specsOf = (defs) => new reg.ToolRegistry(defs, ENV).specs();

/** 一次调用那一面：工具体拿到的 signal / report / usage。 */
function run() {
  const calls = [];
  return {
    signal: new AbortController().signal,
    report: () => {},
    usage: { record: (n) => calls.push(n) },
    calls,
  };
}

describe('specs 产出的 schema', () => {
  const specs = specsOf([
    def(),
    def({
      name: 'search',
      description: '全文检索',
      parameters: schema.objectSchema(
        {
          pattern: schema.str('要找的字面量'),
          kinds: schema.strArray('限定种类'),
          regex: schema.bool('按正则搜'),
          limit: schema.int('最多返回几条'),
        },
        ['pattern']
      ),
    }),
  ]);

  test('每条只带 name / description / parameters 三个字段', () => {
    assert.deepEqual(Object.keys(specs[0]).sort(), ['description', 'name', 'parameters']);
  });

  test('run 不会漏进 spec（它是本地函数，透传给 API 会炸）', () => {
    assert.equal('run' in specs[0], false, JSON.stringify(specs[0]));
  });

  test('intent 也不会漏进 spec', () => {
    const s = specsOf([def({ intent: () => ({ gate: 'auto', title: 'x' }) })])[0];
    assert.equal('intent' in s, false, JSON.stringify(s));
  });

  test('parameters 原样透传', () => {
    assert.equal(specs[0].parameters.type, 'object');
    assert.deepEqual(specs[0].parameters.required, ['path']);
  });

  test('数组参数带 items 类型', () => {
    assert.equal(specs[1].parameters.properties.kinds.items.type, 'string');
  });

  test('additionalProperties 关掉——模型多塞字段要当场看得出来', () => {
    assert.equal(specs[0].parameters.additionalProperties, false);
  });

  test('names 是注册顺序，也就是模型看到的顺序', () => {
    assert.deepEqual(new reg.ToolRegistry([def(), def({ name: 'search' })], ENV).names(), [
      'read',
      'search',
    ]);
  });
});

describe('校验：名字', () => {
  test('名字重复要报出来', () => {
    assert.throws(() => specsOf([def(), def()]), /重复/);
  });

  test('大写字母不收（各家 API 的字符集取交集）', () => {
    assert.throws(() => specsOf([def({ name: 'readFile' })]), /小写/);
  });

  test('空名字不收', () => {
    assert.throws(() => specsOf([def({ name: '' })]), /小写|无名/);
  });

  test('下划线合法', () => {
    assert.equal(specsOf([def({ name: 'read_file' })])[0].name, 'read_file');
  });
});

describe('校验：描述', () => {
  test('工具没有描述要报出来', () => {
    assert.throws(() => specsOf([def({ description: '  ' })]), /描述/);
  });

  test('参数没有描述要报出来', () => {
    const parameters = { type: 'object', properties: { path: { type: 'string' } }, required: [] };
    assert.throws(() => specsOf([def({ parameters })]), /description/);
  });
});

describe('校验：参数必须扁平', () => {
  test('嵌套对象参数被拒', () => {
    const parameters = {
      type: 'object',
      properties: {
        target: { type: 'object', description: '目标', properties: { kind: { type: 'string' } } },
      },
      required: [],
    };
    assert.throws(() => specsOf([def({ parameters })]), /嵌套|摊平/);
  });

  test('对象数组被拒', () => {
    const parameters = {
      type: 'object',
      properties: { edits: { type: 'array', description: '若干编辑', items: { type: 'object' } } },
      required: [],
    };
    assert.throws(() => specsOf([def({ parameters })]), /摊平/);
  });

  const listOf = (items) => ({
    type: 'object',
    properties: { edits: { type: 'array', description: '若干编辑', items } },
    required: [],
  });
  const word = { type: 'string', description: '一段文字' };

  test('元素只有标量字段的对象数组放行，原样透传', () => {
    const parameters = schema.objectSchema({ edits: schema.objArray('若干编辑', { old: schema.str('原文'), n: schema.int('第几处') }, ['old']) });
    assert.deepEqual(specsOf([def({ parameters })])[0].parameters.properties.edits.items, {
      type: 'object',
      properties: { old: { type: 'string', description: '原文' }, n: { type: 'integer', description: '第几处' } },
      required: ['old'],
      additionalProperties: false,
    });
  });

  test('objArray 没给 required 时每个字段都必填', () => {
    assert.deepEqual(schema.objArray('x', { old: schema.str('原文'), new: schema.str('改成') }).items.required, ['old', 'new']);
  });

  test('元素里再套对象、数组照旧拒', () => {
    for (const inner of [
      { type: 'object', description: '再套一层', properties: { a: word } },
      { type: 'array', description: '再套一层', items: { type: 'string' } },
    ]) {
      const parameters = listOf({ type: 'object', properties: { old: word, where: inner }, required: [] });
      assert.throws(() => specsOf([def({ parameters })]), /edits 的元素里 where 不是标量.*摊平/);
    }
    assert.throws(() => specsOf([def({ parameters: listOf({ type: 'array', items: { type: 'string' } }) })]), /摊平/);
  });

  test('元素的字段没有说明、required 写了没有的字段：拒', () => {
    assert.throws(() => specsOf([def({ parameters: listOf({ type: 'object', properties: { old: { type: 'string' } } }) })]), /old 没有 description/);
    assert.throws(() => specsOf([def({ parameters: listOf({ type: 'object', properties: { old: word }, required: ['new'] }) })]), /edits 的元素：required 里的 new/);
  });

  test('没说元素类型的数组被拒', () => {
    const parameters = {
      type: 'object',
      properties: { kinds: { type: 'array', description: '种类' } },
      required: [],
    };
    assert.throws(() => specsOf([def({ parameters })]), /元素类型/);
  });
});

describe('校验：必填字段', () => {
  test('required 里出现 properties 没有的键要报出来', () => {
    const parameters = {
      type: 'object',
      properties: { path: { type: 'string', description: '路径' } },
      required: ['path', 'offset'],
    };
    assert.throws(() => specsOf([def({ parameters })]), /offset/);
  });

  test('parameters 不是 object schema 时报出来', () => {
    assert.throws(() => specsOf([def({ parameters: { type: 'string' } })]), /object/);
  });
});

describe('objectSchema 助手', () => {
  test('没给 required 时是空数组，不是 undefined', () => {
    assert.deepEqual(schema.objectSchema({ a: schema.str('a') }).required, []);
  });

  test('str 带候选值时产出 enum', () => {
    assert.deepEqual(schema.str('能力', ['discuss', 'generate']).enum, ['discuss', 'generate']);
  });
});

// ★ 这一组是「换个调用方也不会漏掉」的那一半：从前它们散在 agent 的循环里。
describe('invoke 绝不抛', () => {
  test('认不出的名字回一条结果，而不是异常', async () => {
    const r = await new reg.ToolRegistry([def()], ENV).invoke('并不存在的工具', {}, run());
    assert.equal(r.ok, false);
    assert.ok(r.error.includes('没有叫'), r.error);
  });

  // 名单从实际注册的那一份来：写死一串名字，加了工具之后这句话就在撒谎。
  test('顺带告诉模型有哪些可用', async () => {
    const r = await new reg.ToolRegistry([def(), def({ name: 'search' })], ENV).invoke('x', {}, run());
    assert.ok(r.error.includes('read / search'), r.error);
  });

  test('工具抛异常变成 error 结果', async () => {
    const boom = def({
      name: 'boom',
      run: async () => {
        throw new Error('磁盘着火了');
      },
    });
    const r = await new reg.ToolRegistry([boom], ENV).invoke('boom', { path: 'a.md' }, run());
    assert.equal(r.ok, false);
    assert.ok(r.text.includes('磁盘着火了'), r.text);
  });

  test('出错时 text 就是那句错误（模型只读 text）', async () => {
    const bad = def({ name: 'bad', run: async () => ({ text: '', error: '路径超出工程目录' }) });
    const r = await new reg.ToolRegistry([bad], ENV).invoke('bad', { path: 'a.md' }, run());
    assert.equal(r.text, '路径超出工程目录');
  });

  test('成功时带出耗时', async () => {
    const ok = def({ name: 'gen', run: async () => ({ text: '好了' }) });
    const r = await new reg.ToolRegistry([ok], ENV).invoke('gen', { path: 'a.md' }, run());
    assert.equal(r.ok, true);
    assert.equal(typeof r.elapsedMs, 'number');
  });
});

describe('入参校验：run 之前先过一遍', () => {
  const search = def({
    name: 'search',
    parameters: schema.objectSchema(
      {
        pattern: schema.str('要找的字面量'),
        kinds: schema.strArray('限定种类'),
        regex: schema.bool('按正则搜'),
        limit: schema.int('最多返回几条'),
        mode: schema.str('怎么搜', ['fast', 'full']),
      },
      ['pattern']
    ),
    run: async () => ({ text: '跑了' }),
  });
  const check = (args) => new reg.ToolRegistry([search], ENV).check('search', args);

  test('合法的入参放过', () => {
    assert.equal(check({ pattern: '林', kinds: ['chapter'], regex: true, limit: 5, mode: 'fast' }), undefined);
  });

  test('空串不算缺（「不能为空」由工具自己说）', () => {
    assert.equal(check({ pattern: '' }), undefined);
  });

  test('缺必填时说出缺哪个、那个参数是干什么的', () => {
    assert.equal(check({}), '缺少参数：pattern（要找的字面量）');
  });

  test('类型不对', () => {
    assert.ok(check({ pattern: 1 }).includes('pattern 应该是字符串'));
    assert.ok(check({ pattern: 'a', limit: 1.5 }).includes('limit 应该是整数'));
    assert.ok(check({ pattern: 'a', regex: 'yes' }).includes('regex 应该是'));
    assert.ok(check({ pattern: 'a', kinds: 'chapter' }).includes('kinds 应该是数组'));
    assert.ok(check({ pattern: 'a', kinds: [1] }).includes('元素是字符串'));
  });

  test('不在枚举里', () => {
    assert.equal(check({ pattern: 'a', mode: 'slow' }), 'mode 只能是：fast / full。');
  });

  test('多塞了 schema 里没有的键', () => {
    assert.ok(check({ pattern: 'a', path: 'x' }).startsWith('没有 path 这个参数'));
  });

  test('工具自己的 check 先说，它放过了再走通用校验', () => {
    const own = def({ check: (args) => (args.path === 'bad' ? '工具自己的话' : undefined) });
    const reg1 = new reg.ToolRegistry([own], ENV);
    assert.equal(reg1.check('read', { path: 'bad' }), '工具自己的话');
    assert.ok(reg1.check('read', { path: 'ok', extra: 1 }).startsWith('没有 extra'));
  });

  test('名字不认识时不归它管（invoke 会说「没有叫 X 的工具」）', () => {
    assert.equal(new reg.ToolRegistry([search], ENV).check('nope', {}), undefined);
  });

  test('invoke 校验不过就不跑工具体', async () => {
    let ran = false;
    const spy = def({ run: async () => ((ran = true), { text: '' }) });
    const r = await new reg.ToolRegistry([spy], ENV).invoke('read', { path: 3 }, run());
    assert.equal(r.ok, false);
    assert.equal(ran, false);
    assert.ok(r.text.includes('path 应该是字符串'), r.text);
  });
});

describe('入参校验：对象数组逐项查', () => {
  const batch = def({
    name: 'batch',
    parameters: schema.objectSchema({
      edits: schema.objArray('若干编辑', { old: schema.str('原文'), new: schema.str('改成'), how: schema.str('怎么改', ['once', 'all']) }, ['old', 'new']),
    }),
  });
  const check = (edits) => new reg.ToolRegistry([batch], ENV).check('batch', { edits });
  const good = { old: '甲', new: '' };

  test('合法的放过：可选字段可以不给或给 null，空串不算缺', () => {
    assert.equal(check([good, { ...good, how: 'all' }, { ...good, how: null }]), undefined);
    assert.equal(check([]), undefined);
  });

  test('缺字段：说出第几项、缺哪个、那个字段是干什么的', () => {
    assert.equal(check([good, { old: '乙' }]), 'edits 第 2 项缺少：new（改成）');
    assert.equal(check([good, good, { old: null, new: 'x' }]), 'edits 第 3 项缺少：old（原文）');
  });

  test('多字段：说出第几项、可用的是哪几个', () => {
    assert.equal(check([{ ...good, all: true }]), 'edits 第 1 项没有 all 这个字段。可用的是：old / new / how。');
    assert.ok(check([JSON.parse('{"old":"甲","new":"乙","__proto__":"x"}')]).includes('没有 __proto__ 这个字段'));
  });

  test('类型不对、不在枚举里', () => {
    assert.equal(check([good, { old: 1, new: '' }]), 'edits 第 2 项的 old 应该是字符串。');
    assert.equal(check([{ ...good, how: 'twice' }]), 'edits 第 1 项的 how 只能是：once / all。');
  });

  test('元素根本不是对象、整个不是数组', () => {
    for (const bad of [['甲'], [null], [[good]], good, '甲']) {
      assert.equal(check(bad), 'edits 应该是数组（元素是对象）。', JSON.stringify(bad));
    }
  });
});

describe('工具体拿到环境 + 这一次调用', () => {
  test('两边合成一份 ctx 递进去', async () => {
    let seen;
    const spy = def({ name: 'spy', run: async (ctx) => ((seen = ctx), { text: '' }) });
    const r = run();
    await new reg.ToolRegistry([spy], { ...ENV, sessionId: 's7' }).invoke('spy', { path: 'a.md' }, r);
    assert.equal(seen.sessionId, 's7');
    assert.equal(seen.signal, r.signal);
    assert.equal(typeof seen.usage.record, 'function');
  });
});

describe('意图：工具不报时兜一个通用的', () => {
  const intentOf = (d, args = {}) => new reg.ToolRegistry([d], ENV).intent(d.name, args);

  test('读类工具归 auto', () => {
    assert.equal(intentOf(def()).gate, 'auto');
  });

  // 宁可多问，也不要有一条没人想过的路。
  test('写盘或花钱的归 mutating', () => {
    assert.equal(intentOf(def({ mutating: true })).gate, 'mutating');
    assert.equal(intentOf(def({ costly: true })).gate, 'mutating');
  });

  test('工具自己报了就用它那一份', () => {
    const d = def({ intent: () => ({ gate: 'always', title: '改一段文字', detail: '原文：甲 → 乙' }) });
    assert.deepEqual(intentOf(d), { gate: 'always', title: '改一段文字', detail: '原文：甲 → 乙' });
  });

  test('认不出的名字没有意图', () => {
    assert.equal(new reg.ToolRegistry([def()], ENV).intent('没这个', {}), undefined);
  });
});
