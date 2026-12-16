/**
 * 工程页角色、设定行右键「按章看…」：写第 N 章时这张卡（这条设定）按章切好的样子（model/slice.ts），与 `brief` / `write` 带进上下文的
 * 是同一个函数。前端发 `requestSlicePreview`，后端回 `slicePreview`（同一个 `requestId`）——按需要、不常驻推送。构建见
 * `views/slicePreview.ts`：只读、不调模型、不写盘。前端只画（`media/src/view/slicePreview.ts`）。
 */
export interface SlicePreview {
  relPath: string;
  kind: 'character' | 'lore';
  /** 角色名或设定标题。 */
  name: string;
  /** 写第几章时的样子。 */
  chapter: number;
  /** 切好的整张卡（整条设定），与写正文时带进上下文的一样（不含现算的此刻处境）。 */
  text: string;
  /** 底稿提醒（`baseThrough` 不早于本章时），没有是空串。 */
  warning: string;
  /** 按切片没带的，一句话；都带了是空串。 */
  cut: string;
  /** 当明面带的暗设：「第 R 章揭开：真相」。 */
  revealed: string[];
  /** 没揭开、不带的暗设几条。 */
  hidden: number;
}
