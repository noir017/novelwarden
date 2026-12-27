/**
 * 参数 schema 的写法，以及守着它的那批校验。
 *
 * ## 模型只看得见两样东西
 *
 * `description` 与 `parameters`。它决定「这一步该调哪个工具、参数怎么填」时，
 * 手上就这些。所以这一层真正的活不是转换格式（那是十行），而是**把描述与
 * schema 的写法钉死**——描述会慢慢跑偏，schema 会慢慢长出嵌套，两者都不会
 * 报错，只会让模型的调用成功率一点点掉下去。
 *
 * ## 描述怎么写：三条原则
 *
 * 1. **说清坐标系**。agent 只按书里的对象说话：`chapter:12`、`plot:12`、`character:林默`、`lore:势力/黑雾`、
 *    `thread:主线`、`config` / `premise` / `style` / `global`，可带 `#小节`。磁盘上怎么放（元数据目录、分卷子目录、
 *    前导零、细纲镜像正文）只由 `tools/novel/locator.ts` 换算一次，描述里不写目录——写了，模型就会去拼路径，
 *    拼错了反复重试；换算规则一改，描述就在撒谎。
 * 2. **说清限制**。「一次最多返回 400 行，超出会截断并告诉你截了多少」——
 *    这既是第 2 条（不静默截断）的落点，也是让模型知道「还有下一页」的唯一
 *    途径。
 * 3. **不写领域知识**。「细纲的关键事件写到什么程度、看点怎么留」那几句在
 *    `context/prompts.ts` 里，由内置单章生成**那次调用**自己带着。在工具
 *    描述里再写一遍，一是白烧 token（每一轮都要发），二是两处迟早跑偏——
 *    而跑偏之后没有任何测试会红。
 *
 * ## 参数尽量扁平
 *
 * `{target, offset, limit}`（target 是一个字符串 `chapter:12`）好过 `{target: {kind, chapterNo}}`。嵌套
 * 对象是模型最容易填错的地方，而填错的表现是一次白花的往返。所以
 * {@link validateToolDef} **直接拒绝嵌套对象属性**，不是靠人记得。
 *
 * 只放行一种：**元素只有标量字段的对象数组**（{@link objArray}），给「一次交几处修改」（`edit` 的
 * `edits: [{old, new}]`）用。拆成几次调用，中间就会留下只改了一半的稿；拆成两个并排的数组，模型
 * 数错一格就张冠李戴。元素里再套对象或数组照旧拒绝；缺字段、多字段、类型不对由 {@link checkArgs}
 * 说清是第几项。
 */
import type { ToolDef } from './types';

type ScalarType = 'string' | 'number' | 'integer' | 'boolean';

/** 对象数组的元素：字段只有标量。 */
interface ItemObjectSchema {
  type: 'object';
  properties: Record<string, PropSchema>;
  required: string[];
  additionalProperties: false;
}

interface PropSchema {
  type: ScalarType | 'array';
  description: string;
  items?: { type: ScalarType } | ItemObjectSchema;
  enum?: string[];
}

const SCALAR_TYPES: readonly string[] = ['string', 'number', 'integer', 'boolean'] satisfies ScalarType[];

export function str(description: string, values?: string[]): PropSchema {
  return values ? { type: 'string', description, enum: values } : { type: 'string', description };
}

export function int(description: string): PropSchema {
  return { type: 'integer', description };
}

export function bool(description: string): PropSchema {
  return { type: 'boolean', description };
}

export function strArray(description: string): PropSchema {
  return { type: 'array', description, items: { type: 'string' } };
}

/** 对象数组，元素的字段只能是标量（见文件头）。`required` 缺省是全部字段。 */
export function objArray(description: string, props: Record<string, PropSchema>, required: string[] = Object.keys(props)): PropSchema {
  return { type: 'array', description, items: { type: 'object', properties: props, required, additionalProperties: false } };
}

/**
 * 拼一个对象 schema。`required` 里的键必须在 `props` 里，否则
 * {@link validateToolDef} 会报出来。
 *
 * `additionalProperties: false` 是有意的：模型多塞一个字段时我们希望**当场
 * 知道**，而不是安静地忽略掉一个它以为自己传了的参数。
 */
export function objectSchema(
  props: Record<string, PropSchema>,
  required: string[] = []
): Record<string, unknown> {
  return { type: 'object', properties: props, required, additionalProperties: false };
}

/**
 * 校验一条定义。返回一句人话说明哪里不对，没问题时返回 undefined。
 *
 * 调用方（{@link ToolRegistry}）拿到说明就抛。这不是防御性编程：这些 schema
 * 是我们自己写的常量，跑一次就固定下来了。抛在注册那一刻等于把「描述写歪了」
 * 变成一条红测试，而不是三个月后某次对话里模型莫名其妙填错参数。
 */
export function validateToolDef(def: ToolDef, seen: ReadonlySet<string>): string | undefined {
  if (!/^[a-z][a-z0-9_]*$/.test(def.name ?? '')) {
    // 各家 API 对工具名的字符集要求不一，取交集最省心。
    return '名字只能是小写字母、数字与下划线，且以字母开头';
  }
  if (seen.has(def.name)) {
    return '名字重复了——同名工具模型只认得出一个，另一个永远调不到';
  }
  if (!def.description?.trim()) {
    return '没有描述。模型只靠描述与参数决定怎么用它';
  }

  const schema = def.parameters as { type?: unknown; properties?: unknown; required?: unknown };
  if (schema?.type !== 'object' || !isPlainObject(schema.properties)) {
    return 'parameters 必须是 `{ type: "object", properties: {…} }`';
  }
  const props = schema.properties as Record<string, unknown>;

  for (const [key, raw] of Object.entries(props)) {
    if (!isPlainObject(raw)) {
      return `参数 ${key} 的 schema 不是对象`;
    }
    // 这条路上的输入可能是手写的字面量 schema（测试里就是），所以按最松的
    // 形状读，不套 PropSchema——校验器自己不该假设被校验的东西已经合法。
    const type = typeof raw.type === 'string' ? raw.type : '';
    const description = typeof raw.description === 'string' ? raw.description : '';
    const items = isPlainObject(raw.items) ? raw.items : undefined;

    if (!description.trim()) {
      return `参数 ${key} 没有 description——模型看不出该填什么`;
    }
    // 扁平：嵌套对象是模型最容易填错的地方。
    if (type === 'object') {
      return `参数 ${key} 是嵌套对象。摊平成几个标量参数（{path, offset, limit} 好过 {target:{…}}）`;
    }
    if (type === 'array') {
      if (items?.type === undefined) {
        return `参数 ${key} 是数组但没说元素类型`;
      }
      if (items.type === 'object') {
        const issue = itemObjectIssue(key, items);
        if (issue) {
          return issue;
        }
      } else if (!SCALAR_TYPES.includes(String(items.type))) {
        return `参数 ${key} 的元素不是标量。摊平它`;
      }
    }
  }

  return requiredIssue(schema.required, props);
}

/** 对象数组的元素：字段要列出来、都是标量、各有说明；再套一层就拒。 */
function itemObjectIssue(key: string, items: Record<string, unknown>): string | undefined {
  const fields = isPlainObject(items.properties) ? items.properties : {};
  if (Object.keys(fields).length === 0) {
    return `参数 ${key} 是对象数组但没列出元素的字段。列出来，或者摊平它`;
  }
  for (const [name, field] of Object.entries(fields)) {
    if (!isPlainObject(field) || !SCALAR_TYPES.includes(String(field.type))) {
      return `参数 ${key} 的元素里 ${name} 不是标量：对象数组的元素只能有标量字段，再嵌套就摊平它`;
    }
    if (typeof field.description !== 'string' || !field.description.trim()) {
      return `参数 ${key} 的元素里 ${name} 没有 description——模型看不出该填什么`;
    }
  }
  const issue = requiredIssue(items.required, fields);
  return issue && `参数 ${key} 的元素：${issue}`;
}

function requiredIssue(raw: unknown, props: Record<string, unknown>): string | undefined {
  const required = raw ?? [];
  if (!Array.isArray(required)) {
    return 'required 必须是数组';
  }
  const stray = required.find((key) => !(String(key) in props));
  return stray === undefined ? undefined : `required 里的 ${String(stray)} 不在 properties 里`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 按 `parameters` 校验一次调用的入参：缺必填、类型不对、不在枚举里、多塞了 schema 里没有的键。
 * 返回一句给模型的话，没问题时 undefined。
 *
 * 只认 {@link objectSchema} 拼得出的那几种形状。空串不算缺——`edit` 的 `new` 就是靠空串表示删掉，
 * 「不能为空」由各工具自己的 `check` 说。
 */
export function checkArgs(parameters: Record<string, unknown>, args: Record<string, unknown>): string | undefined {
  const props = (isPlainObject(parameters.properties) ? parameters.properties : {}) as Record<string, PropSchema>;
  const required = Array.isArray(parameters.required) ? (parameters.required as string[]) : [];

  const missing = required.filter((key) => args[key] === undefined || args[key] === null);
  if (missing.length > 0) {
    return `缺少参数：${missing.map((k) => `${k}（${props[k]?.description ?? ''}）`).join('；')}`;
  }
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined || value === null) {
      continue;
    }
    const prop = props[key];
    if (!prop) {
      return `没有 ${key} 这个参数。可用的是：${Object.keys(props).join(' / ')}。`;
    }
    const items = prop.items;
    if (!matchesType(prop.type, value) || (items && !(value as unknown[]).every((v) => matchesType(items.type, v)))) {
      return `${key} 应该是${TYPE_NAMES[prop.type]}${items ? `（元素是${TYPE_NAMES[items.type]}）` : ''}。`;
    }
    if (items?.type === 'object') {
      const issue = checkItems(key, items, value as Record<string, unknown>[]);
      if (issue) {
        return issue;
      }
    }
    if (prop.enum && !prop.enum.includes(value as string)) {
      return `${key} 只能是：${prop.enum.join(' / ')}。`;
    }
  }
  return undefined;
}

/** 对象数组逐项查：缺字段、多字段、类型。第几项从 1 数，与 `applyEditsAtOnce` 的报错同一个数法。 */
function checkItems(key: string, items: ItemObjectSchema, list: readonly Record<string, unknown>[]): string | undefined {
  for (let i = 0; i < list.length; i++) {
    const at = `${key} 第 ${i + 1} 项`;
    const item = list[i];
    const missing = items.required.filter((name) => item[name] === undefined || item[name] === null);
    if (missing.length > 0) {
      return `${at}缺少：${missing.map((name) => `${name}（${items.properties[name]?.description ?? ''}）`).join('；')}`;
    }
    for (const [name, value] of Object.entries(item)) {
      if (value === undefined || value === null) {
        continue;
      }
      const field = Object.hasOwn(items.properties, name) ? items.properties[name] : undefined;
      if (!field) {
        return `${at}没有 ${name} 这个字段。可用的是：${Object.keys(items.properties).join(' / ')}。`;
      }
      if (!matchesType(field.type, value)) {
        return `${at}的 ${name} 应该是${TYPE_NAMES[field.type]}。`;
      }
      if (field.enum && !field.enum.includes(value as string)) {
        return `${at}的 ${name} 只能是：${field.enum.join(' / ')}。`;
      }
    }
  }
  return undefined;
}

type ValueType = PropSchema['type'] | 'object';

const TYPE_NAMES: Record<ValueType, string> = {
  string: '字符串',
  number: '数字',
  integer: '整数',
  boolean: 'true / false',
  array: '数组',
  object: '对象',
};

function matchesType(type: ValueType, value: unknown): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    case 'object':
      return isPlainObject(value);
  }
}
