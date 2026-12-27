/**
 * Novelwarden 这套工具（13 个），按**它动的是什么**分：
 *
 * | 工具 | 管什么 |
 * |---|---|
 * | `catalog` / `read` / `search` | 查：看全书有什么、读一个对象或其中一节、全文搜 |
 * | `brief` / `check` / `impact` | 查：写前简报、确定性体检、改动影响面（只读、不花钱） |
 * | `write` / `edit` | 落盘：写一个对象或其中一节（当场校验）、改一段文字 |
 * | `rename` | 改名：一章（正文与细纲一起）、角色卡、设定、叙事线——名字就是文件名，只改文件名 |
 * | `sync` | 同步一章：照正文反向更新那一章细纲（唯一调模型的） |
 * | `annotations` | 作者留的批注：列出来、看全文、回一句话（改正文仍用 `edit`） |
 * | `ledger` | 章节履历：外部工具对一章做过什么（检测、改写、校准），只追加；当前状态与「之后正文改过没有」现算 |
 * | `candidate` | 章节候选稿：从某一章另开一份、比、匿名分享、按核准的版本写回、放弃；读改查一版用 `read` / `edit` / `write` / `check` |
 *
 * 全部以对象名 `target` 说话（`chapter:12`、`character:林默#身份`），磁盘布局只由 [locator.ts](locator.ts) 换算。
 * 读写几个是 `Workspace` 读写网关的**薄包装**；三个查询工具是 `views/` 与 `generation/chapterCheck.ts` 已有聚合的只读口子。
 * `sync` 跑的是工程页「同步」背后的同一个函数；角色卡、设定、叙事线定义这些事实由 agent 自己写，
 * Novelwarden 管校验与记账。批量同步、重建全文大纲、建卡、设定整合、提炼、拆书只在工程页做。
 * `annotations`、`ledger` 与 `candidate` 用 [actions.ts](actions.ts) 的动作表。
 *
 * ## 怎么分才算合理
 *
 * 一个工具的参数就是它的全部用法：每个参数都对这个工具的大多数动作有意义，模型不必记「哪个动作
 * 认哪个参数」。工具之间按作者心里的那几块分（流水线、定稿、角色……），与工程页上按钮的
 * 分组一致。加动作先想它属于哪一块；只有哪一块都不像、参数也合不进去时才新开一个工具。
 *
 * ## 明确不给的
 *
 * **删除、移动。** `workspace` 上有 `remove` / `move`，但不暴露：收益接近零（作者要删东西会自己删），而一次误操作的
 * 收拾成本极高。改名例外（`rename`）：名字只存一处（名字就是文件名），改名只改文件名、不碰内容，改动账记成一条「改名」、
 * 撤销就是改回原名；挪卷、改分卷名、移出所在目录仍然不给。同理没有 `bash`、没有工程根之外的路径、没有裸 `fs`、没有初始化工程
 * （AGENTS 第 25 条）。也不给 `generate` / `pipeline`（第 24 条）。
 * **批量与整理动作也不给**：它们一次调几十次模型，作者在工程页点、看着确认框决定。
 */
import type { ToolDef, ToolEnv } from '../types';
import { ToolRegistry } from '../registry';
import { annotationsTool } from './annotations';
import { briefTool } from './brief';
import { candidateTool } from './candidate';
import { checkTool } from './check';
import { editTool } from './edit';
import { impactTool } from './impact';
import { ledgerTool } from './ledger';
import { catalogTool } from './catalog';
import { readTool } from './read';
import { renameTool } from './rename';
import { searchTool } from './search';
import { syncTool } from './sync';
import { writeTool } from './write';

export {
  annotationsTool,
  briefTool,
  candidateTool,
  catalogTool,
  checkTool,
  editTool,
  impactTool,
  ledgerTool,
  readTool,
  renameTool,
  searchTool,
  syncTool,
  writeTool,
};

/**
 * 全部工具。**顺序即模型看到的顺序**：读在前、写在后、同步与批注最后，让它先形成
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
  renameTool,
  syncTool,
  annotationsTool,
  ledgerTool,
  candidateTool,
];

/** 绑一份环境，得到一个能被调用的工具集。调用方（MCP 的执行端）只要一份 `ToolEnv`。 */
export function createNovelTools(env: ToolEnv, defs: ToolDef[] = NOVEL_TOOLS): ToolRegistry {
  return new ToolRegistry(defs, env);
}
