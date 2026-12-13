/**
 * Novelwarden 这套工具，按**它动的是什么**分：
 *
 * | 工具 | 管什么 |
 * |---|---|
 * | `list` / `read` / `search` | 查：看目录、读文件、全文搜 |
 * | `brief` / `check` / `impact` | 查：写前简报、确定性体检、改动影响面（只读、不花钱） |
 * | `write` / `edit` | 落盘：写一份文件、改一段文字 |
 * | `summary` | 定稿与全文大纲 |
 * | `characters` | 角色卡 |
 * | `extract` | 提炼：文风、设定、叙事线 |
 * | `book` | 拆书：导入原稿、从已写正文补齐、从参考书学写法 |
 * | `annotations` | 作者留的批注：列出来、回一句话（改正文仍用 `edit`） |
 *
 * 读写五个是**薄包装**：`Workspace` 的读写网关；三个查询工具是 `views/` 与 `generation/chapterCheck.ts` 已有聚合的只读口子。
 * 后六个是工程页按钮的口子（[actions.ts](actions.ts)），每个动作就是
 * 那颗按钮背后的同一个函数，途中的确认由调用方替作者答掉（`controller/mcp.ts`）。
 *
 * ## 怎么分才算合理
 *
 * 一个工具的参数就是它的全部用法：每个参数都对这个工具的大多数动作有意义，模型不必记「哪个动作
 * 认哪个参数」。工具之间按作者心里的那几块分（流水线、定稿、角色……），与工程页上按钮的
 * 分组一致。加动作先想它属于哪一块；只有哪一块都不像、参数也合不进去时才新开一个工具。
 *
 * ## 明确不给的
 *
 * **删除、改名、移动。** `workspace` 上有 `remove` / `move`，但不暴露：收益接近零（作者要删东西
 * 会自己删），而一次误操作的收拾成本极高——章节改名会连带搬走草稿与细纲，作者要在好几处找回来。同理没有 `bash`、没有工程根之外的路径、没有裸 `fs`、没有初始化工程、
 * （AGENTS 第 25 条）。**审稿与修稿也不给**：报告要作者勾选之后才修稿，他在对话页自己做。
 */
import type { ToolDef, ToolEnv } from '../types';
import { ToolRegistry } from '../registry';
import { annotationsTool } from './annotations';
import { bookTool } from './book';
import { briefTool } from './brief';
import { charactersTool } from './characters';
import { checkTool } from './check';
import { editTool } from './edit';
import { extractTool } from './extract';
import { impactTool } from './impact';
import { catalogTool } from './catalog';
import { loreTool } from './lore';
import { readTool } from './read';
import { searchTool } from './search';
import { summaryTool } from './summary';
import { writeTool } from './write';

export {
  annotationsTool,
  bookTool,
  briefTool,
  catalogTool,
  charactersTool,
  checkTool,
  editTool,
  extractTool,
  impactTool,
  loreTool,
  readTool,
  searchTool,
  summaryTool,
  writeTool,
};

/**
 * 全部工具。**顺序即模型看到的顺序**：读在前、写在后、工程动作最后，让它先形成
 * 「先看一眼再动手」的路径（写前简报、体检、影响面紧跟在读三件之后）。
 */
export const NOVEL_TOOLS: ToolDef[] = [
  catalogTool,
  readTool,
  searchTool,
  briefTool,
  checkTool,
  impactTool,
  writeTool,
  editTool,
  summaryTool,
  charactersTool,
  loreTool,
  extractTool,
  bookTool,
  annotationsTool,
];

/** 绑一份环境，得到一个能被调用的工具集。调用方（MCP 的执行端）只要一份 `ToolEnv`。 */
export function createNovelTools(env: ToolEnv, defs: ToolDef[] = NOVEL_TOOLS): ToolRegistry {
  return new ToolRegistry(defs, env);
}
