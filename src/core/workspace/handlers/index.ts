/**
 * 种类 → handler 注册表。
 *
 * 认不出的种类落到 `plain`（纯文本进出、无记账）——**绝不抛**：网关不该
 * 因为一个没登记的种类就拒绝写一个普通文本文件。
 */
import { ArtifactKind } from '../kind';
import { Handler } from './types';
import { docHandler } from './doc';
import { plainHandler } from './plain';
import { settingHandler } from './setting';
import { plotHandler } from './plot';
import { chapterHandler } from './chapter';

const REGISTRY: Partial<Record<ArtifactKind, Handler>> = {
  setting: settingHandler,
  style: docHandler,
  review: docHandler,
  globalSummary: docHandler,
  threads: docHandler,
  sensitive: plainHandler,
  character: docHandler,
  lore: docHandler,
  plot: plotHandler,
  chapter: chapterHandler,
  other: plainHandler,
  draft: plainHandler,
};

export function handlerFor(kind: ArtifactKind): Handler {
  return REGISTRY[kind] ?? plainHandler;
}

export type { Handler, HandlerCtx, HandlerWriteResult } from './types';
