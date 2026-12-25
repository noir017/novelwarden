/**
 * handler 的共享形状。
 *
 * 一个 handler 回答三个问题：
 *
 * 1. **渲染**：结构化产物（`Artifact`）该变成这个种类的什么文件内容。
 * 2. **记账**：写完之后要把哪个上游指纹落进 frontmatter。
 * 3. **伴生**：改名/移动时要连带搬走什么。
 *
 * 三件事都可选。`plain` 三件都不做，`plot` 只做前两件（细纲改名不带走别的东西），`chapter` 做伴生
 * （草稿与细纲都镜像正文的路径，跟着正文搬）。
 */
import { NovelProject } from '../../model/project';
import { PathKind } from '../kind';

export interface HandlerCtx {
  project: NovelProject;
  /** 这次写入的目标路径（工作区相对，正斜杠）。 */
  rel: string;
  /** `kindOfPath` 的结果。种类与章号都在里面。 */
  path: PathKind;
}

export interface HandlerWriteResult {
  rel: string;
  skipped?: boolean;
  message: string;
  /**
   * 这次写入连带做了什么（记了哪个 hash、搬了哪个伴生目录）。进日志用。
   * **不静默**：网关替调用方做的事必须说得出来。
   */
  side?: string[];
}

/** 写入之后的记账做了什么。 */
export interface AfterWrite {
  /** 补进 `side` 的说明。 */
  side: string[];
  /** 记账又改写了这份文件时，磁盘上最后的全文；没再动它就不给。 */
  text?: string;
}

export interface Handler {
  /** `text` 落盘、{@link Handler.after} 记完账之后，磁盘上那一份的全文。纯计算，不写盘；记账不改文件的种类不实现它。 */
  booked?(ctx: HandlerCtx, text: string): string;
  /** 写入之后的记账与伴生动作。 */
  after?(ctx: HandlerCtx, text: string): Promise<AfterWrite>;
  /** 改名/移动时要连带搬走什么。返回补进 `side` 的说明。 */
  companions?(ctx: HandlerCtx, from: string, to: string): Promise<string[]>;
  /**
   * 复制出一份之后（`Workspace.copy`，字节原样拷过来）要补的账。`ctx` 是副本，`from` 是原件的路径。
   * 返回补进 `side` 的说明。**复制没有伴生**：草稿、细纲都不跟着复制（副本是新的一份，见 `Workspace.copy`）。
   * 章节不实现它——复制进来的章节由 `copy` 在最后统一同步一次 manifest（与 `deferAfter` 同一个理由）。
   */
  afterCopy?(ctx: HandlerCtx, from: string): Promise<string[]>;
  /** 删除时要连带搬走什么。返回补进 `side` 的说明。 */
  onRemove?(ctx: HandlerCtx, rel: string): Promise<string[]>;
}
