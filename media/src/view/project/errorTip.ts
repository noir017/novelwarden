/**
 * 失败标记的悬停浮窗。
 *
 * 工程页的行上挂着一个感叹号（`rows.ts` 建的 `.row-failure`），鼠标移上去
 * 才说清「哪一步失败了、卡有没有被改、下次会不会重来」。
 *
 * 为什么不用 `title` 属性了事：原生 tooltip 不换行、延迟不可控、而且**选不中**
 * ——失败信息里常有模型返回的片段，用户要复制它去搜。
 *
 * 与另外两只浮窗的取舍：
 * - 不像 `detailTip.ts`（`pointer-events: none`，只复读一行被截断的副标题）：
 *   这里是多行、要能选中复制，所以**鼠标必须进得来**，于是收起要留宽限期
 *   ——从行挪到浮窗要跨一道缝，那一两帧鼠标既不在行上也不在浮窗上。
 * - 不像 `summaryTip.ts` 要向后端单取数据：失败记录已经随 `ProjectTree.failures`
 *   全量推过来了（每条几十字、只有出错的目标才有），直接读缓存即可。
 *
 * 定位在 [../tip.ts](../tip.ts)，四只浮窗共用一份。
 *
 * **触屏**：兼容鼠标事件不当悬停（`touch.ts`）。两个入口，弹出来都是钉住的（按在外面才收）：手指点感叹号本身
 * （点的就是这个标记、看的就是它，不跳到别处），以及长按那一行弹的菜单最前面一项「看失败原因」。
 */
import { el as mk, closestFrom } from '../../dom';
import type { MenuContext, MenuItem } from '../../globals';
import type { FailureView } from '../../protocol';
import { isTouchEvent, lastPointerWasTouch } from '../../touch';
import { logTime } from '../format';
import { onTouchPeek } from '../menu';
import { el } from '../refs';
import { closeOnOutsidePress, placeTip } from '../tip';
import { lastTree } from './treeState';

const HOVER_DELAY_MS = 300;
/** 收起的宽限期：够鼠标从行跨到浮窗，又不至于让它赖着不走。 */
const CLOSE_DELAY_MS = 200;

/** `unpin` 有值说明是钉住的（触屏的入口）。 */
let tip: { key: string; box: HTMLElement; unpin?: () => void } | null = null;
/** 正在等延迟的那个感叹号（延迟到点时用它定位）。 */
let hoverTarget: HTMLElement | null = null;
let hoverTimer: ReturnType<typeof setTimeout> | null = null;
let closeTimer: ReturnType<typeof setTimeout> | null = null;

/** 立刻收起。滚动 / Esc / 右键 / 重渲染用这个，不给宽限。 */
export function hideFailureTip(): void {
  if (hoverTimer) {
    clearTimeout(hoverTimer);
    hoverTimer = null;
  }
  cancelScheduledHide();
  hoverTarget = null;
  if (tip) {
    tip.unpin?.();
    tip.box.remove();
    tip = null;
  }
}

function scheduleHide(): void {
  if (closeTimer) {
    clearTimeout(closeTimer);
  }
  closeTimer = setTimeout(() => {
    closeTimer = null;
    hideFailureTip();
  }, CLOSE_DELAY_MS);
}

function cancelScheduledHide(): void {
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
}

/** 悬停在某个感叹号上：延迟后弹浮窗。 */
function scheduleShow(node: HTMLElement): void {
  const key = node.dataset.failureKey ?? '';
  if (!key) {
    return;
  }
  // mouseover 在行内子元素之间移动时也会冒泡上来。已经为它开着浮窗、或已经
  // 在为它计时了就什么都别做——否则光标微动一下就重置延迟，浮窗永远弹不出来。
  if (tip?.key === key || hoverTarget === node) {
    return;
  }
  hideFailureTip();
  hoverTarget = node;
  hoverTimer = setTimeout(() => {
    hoverTimer = null;
    // 延迟期间行可能被重渲染丢弃，那就不弹了。
    if (!hoverTarget?.isConnected) {
      hoverTarget = null;
      return;
    }
    const target = hoverTarget;
    hoverTarget = null;
    const failures = lastTree?.failures?.[key];
    if (!failures || failures.length === 0) {
      return;
    }
    showTip(target, key, failures);
  }, HOVER_DELAY_MS);
}

function showTip(node: HTMLElement, key: string, failures: FailureView[]): void {
  const box = mk('div', 'failure-tip');
  box.appendChild(buildBody(failures));
  // 鼠标进了浮窗就别收——用户正在读，或者要选中复制。
  box.addEventListener('mouseenter', cancelScheduledHide);
  box.addEventListener('mouseleave', () => {
    if (!tip?.unpin) {
      scheduleHide();
    }
  });
  document.body.appendChild(box);
  tip = { key, box };
  placeTip(node, box);
}

/** 钉住一只失败浮窗（触屏：点感叹号、长按菜单里的「看失败原因」）。 */
function pinFailureTip(mark: HTMLElement): void {
  hideFailureTip();
  const key = mark.dataset.failureKey ?? '';
  const failures = lastTree?.failures?.[key];
  if (!key || !failures || failures.length === 0 || !mark.isConnected) {
    return;
  }
  showTip(mark, key, failures);
  if (tip) {
    tip.unpin = closeOnOutsidePress(tip.box, hideFailureTip);
  }
}

/** 长按一行：这一行挂着失败标记就给「看失败原因」。 */
function peekItems(at: MenuContext): MenuItem[] {
  const row = at.target?.closest<HTMLElement>('.row');
  const mark = row?.querySelector<HTMLElement>('.row-failure');
  if (!row || !mark || !el.projectBody.contains(row)) {
    return [];
  }
  return [{ label: '看失败原因', run: () => pinFailureTip(mark) }];
}

function buildBody(failures: FailureView[]): DocumentFragment {
  const frag = document.createDocumentFragment();
  for (const failure of failures) {
    const item = mk('div', 'failure-tip-item');

    const head = mk('div', 'failure-tip-head');
    head.appendChild(
      mk(
        'span',
        `failure-tip-badge failure-${failure.severity}`,
        failure.severity === 'error' ? '未改动' : '部分完成'
      )
    );
    head.appendChild(mk('span', 'failure-tip-time', logTime(failure.at)));
    item.appendChild(head);

    // textContent（mk 内部就是）而非 innerHTML：这些文本里有模型返回的片段。
    item.appendChild(mk('div', 'failure-tip-msg', failure.message));
    if (failure.detail) {
      item.appendChild(mk('div', 'failure-tip-detail', failure.detail));
    }
    frag.appendChild(item);
  }
  frag.appendChild(mk('div', 'hint failure-tip-foot', '成功一次后这个标记会自动消失。日志页有完整记录。'));
  return frag;
}

export function installFailureTip(): void {
  // 事件委托挂在 projectBody 上：树每次重渲染都会换掉一批行，逐行
  // addEventListener 会随重渲染次数堆积（与另两只浮窗同一套取舍）。
  onTouchPeek(peekItems);

  // 手指点感叹号：看的就是这个标记，钉住它的浮窗（鼠标点它不做事，悬停就看得到）。
  el.projectBody.addEventListener('click', (e) => {
    const mark = closestFrom<HTMLElement>(e.target, '.row-failure');
    if (mark && isTouchEvent(e)) {
      e.stopPropagation();
      pinFailureTip(mark);
    }
  });

  el.projectBody.addEventListener('mouseover', (e) => {
    // 手指点一下之后补发的兼容鼠标事件不是悬停；钉住的浮窗也不跟鼠标走。
    if (lastPointerWasTouch() || tip?.unpin) {
      return;
    }
    const mark = closestFrom<HTMLElement>(e.target, '.row-failure');
    if (mark) {
      cancelScheduledHide();
      scheduleShow(mark);
    } else if (tip) {
      // 挪到了别处：给宽限而不是立刻收——鼠标要去浮窗的话，半路会先扫过
      // 感叹号下方的那道缝。
      scheduleHide();
    } else if (hoverTimer) {
      hideFailureTip();
    }
  });

  el.projectBody.addEventListener('mouseleave', () => {
    if (lastPointerWasTouch() || tip?.unpin) {
      return;
    }
    if (tip) {
      scheduleHide();
    } else {
      hideFailureTip();
    }
  });

  // 右键菜单弹出来时浮窗该让路，两个都是 fixed 会叠在一起。
  el.projectBody.addEventListener('contextmenu', hideFailureTip);

  // 浮窗是 fixed 的，页面一滚就和目标脱节。但**浮窗自己内部的滚动不算**
  // （详情可能好几行，一滚就收等于滚动条形同虚设）。捕获阶段才收得到
  // 内部容器（.project-body）的滚动。
  document.addEventListener(
    'scroll',
    (e) => {
      if (!tip?.box.contains(e.target as Node)) {
        hideFailureTip();
      }
    },
    true
  );

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      hideFailureTip();
    }
  });
}
