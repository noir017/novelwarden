/**
 * 一次最多给外部 agent 读多少原文。`read`（tools/novel/read.ts）与匿名取稿（runtime/blindShares.ts）共用这一份：
 * `runtime/` 不能反过来 import `tools/`，各写一份又迟早跑偏，所以放在两边都够得着的这一层。纯数据、零 import。
 */

/** 一次最多读几行。 */
export const READ_LINE_LIMIT = 400;
/** 一次最多读多少字符。正文常常一行几千字，只按行数截等于不截。 */
export const READ_CHAR_LIMIT = 20000;
