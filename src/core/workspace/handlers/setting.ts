/**
 * `setting` handler：架构层的两份文档（小说配置 / 全书走向）。
 *
 * **渲染**：`Artifact{kind:'settingDoc'}` → 按那一件的小节表重排成文件。
 * 小节换新；配置的 frontmatter（类型、结构、总章数、每章字数、分段格式……）**产物给了就用
 * 产物的，没给就沿用磁盘那份**——作者手定的「全书 100 章」不该因为重写一次梗概
 * 就被抹掉。
 *
 * **不记账**：架构在指纹链的最上游，它自己没有上游可记。它的下游（大纲）记它的
 * 指纹那一步留到二期（大纲的生成移植过来之后）。
 */
import { Handler } from './types';

export const settingHandler: Handler = {};
