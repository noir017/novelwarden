/**
 * `doc` handler：纯文本 + frontmatter，**没有上游指纹**。
 *
 * 接 `style` / `review` / `globalSummary` / `threads` / `character` / `lore` 六种。
 *
 * 它们的共同点是**在指纹链之外**：
 *
 * - `style.md` / 角色卡 / 设定条目根本不在生产链上——它们是横切的记忆与
 *   约束，被装配进 prompt，但不由某一层产物「生出来」。
 * - 审核指南 `review.md` 同样不在链上，而且**连 prompt 都不进**（写审隔离，model/reviewFile.ts）。
 * - `summaries/global.md` 的上游是全部定稿过的细纲，那是一次显式的重建动作
 *   （features/summarize.ts 的 `through` 水位线），不是 hash 传播。
 * - 叙事线（`threads/<线名>.md`，一条线一个文件）只存意图与伏笔定义（机器只追加，逐章事件在各章细纲里，
 *   见 model/threadFile.ts），同样不在链上。
 *
 * 它们只走 `{text}` 那条路，所以这里什么都不用做。
 */
import { Handler } from './types';

export const docHandler: Handler = {};
