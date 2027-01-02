/**
 * 操作记录（设置页「通用 → 操作记录」，缺省关）：前端 `media/src/usage/` 记、`core/runtime/usageLog.ts` 落盘、
 * `scripts/usage-report.js` 分析。零 import，前后端共用。
 *
 * **只记「点了哪颗按钮」，不记内容**：正文、输入、搜索词、书名、章名、人名、路径都不在里面。`label` 是界面上的字，
 * 落盘前只留源码里本来就写着的那些（`usageLog.ts`）。唯一的自由文字是作者自己写的「这里不好用」（`note` 的 `text`）。
 */

/**
 * - `start`：页面加载（或刚打开开关），带版本与屏幕；`hide` / `show`：页面切走 / 切回，算耗时时扣掉。
 * - `click`：点了一下；`menu`：右键或长按；`key`：快捷键（只记带修饰键的、F 键与 Esc，不记打字）。
 * - `layer`：一个弹窗、菜单、面板收起了，带开了多久、里面点过几下。
 * - `send`：发给后端的动作名；`ask`：浏览器自带的确认框；`err`：弹了红色提示；`note`：作者标的「这里不好用」。
 */
export const USAGE_KINDS = ['start', 'hide', 'show', 'click', 'menu', 'key', 'layer', 'send', 'ask', 'err', 'note'] as const;
export type UsageKind = (typeof USAGE_KINDS)[number];

export interface UsageEvent {
  /** 毫秒时刻。 */
  t: number;
  /** 这次页面加载的随机编号。 */
  s: string;
  k: UsageKind;
  /** 控件（`#id`、`[data-tab=chat]` 或 `button.类名`）、弹层、快捷键或消息类型。 */
  at?: string;
  /** 界面上的字。 */
  label?: string;
  /** 在哪一块里（最近一个带 id 的祖先）。 */
  in?: string;
  /** 在同类兄弟里排第几（从 0 起），分清连点的是不是同一行。 */
  n?: number;
  /** `mouse` / `touch` / `pen` / `key`。 */
  via?: string;
  /** 看着能点（是控件，或鼠标移上去是手形）。 */
  ctl?: boolean;
  /** 点的是置灰的控件。 */
  dis?: boolean;
  /** 点下去多少毫秒后界面有变化；-1 是等满了也没有。点输入框、选字不判。 */
  r?: number;
  /** 手指点空时旁边 24px 内的控件。 */
  near?: string;
  /** 手指点的控件有多大（CSS 像素）。 */
  w?: number;
  h?: number;
  /** 弹层开了多久、确认框答了多久（毫秒）。 */
  ms?: number;
  /** 弹层开着时里面点过、选过几下。 */
  acts?: number;
  /** 弹层里打过字。 */
  typed?: boolean;
  /** 确认框点的是不是「确定」。 */
  ok?: boolean;
  /** `send` 的子动作（`action` 字段）。 */
  act?: string;
  /** 界面上没有这个快捷键。 */
  unknown?: boolean;
  /** `start`：版本与屏幕档位（`phone` / `tablet` / `wide`）。 */
  ver?: string;
  screen?: string;
  /** `note`：作者写的那句话。 */
  text?: string;
}

/** 作者写的那句话最长多少字。 */
export const USAGE_NOTE_MAX = 500;

/** 设置页那一组的状态。 */
export interface UsageStatus {
  enabled: boolean;
  /** 存了几天、一共多少字节。 */
  days: number;
  bytes: number;
  /** 存在服务那台机器的哪个目录。 */
  dir: string;
}
