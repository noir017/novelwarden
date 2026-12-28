/**
 * 工程页章节、细纲、角色、设定行右键「查看改动影响」：改这一份之后，后文哪几章、哪几份档案可能受影响
 * （`core/views/impact.ts` 的 `buildImpact`，与 MCP `impact` 同一口径；只读、不自动改稿、不调模型、不写盘）。
 *
 * 复用 `providerModal` 那一层遮罩（同写前简报预览与按章看：插件与独立版都装配了它），里面从上到下：
 * - 只读口径说明与起始章号 / 每组上限筛选条；
 * - 告警（缺少细纲、正文未同步/同步后改过、称呼冲突等）与提取出的关联范围；
 * - 三组命中：已写正文（只读核对）、计划细纲（可先调整）、相关档案与水位滞后，点击任意条目直接打开原文件；
 * - 每条标注直接关联（伏笔、设定、状态继承、连续性事实）或弱关联（仅出场、仅点名）及关联原因，截断时说明余量；
 * - 局限与盲区说明（缺少细纲的章节、正文隐含提及与建议补搜关键词）。
 *
 * 打开就发 `requestImpactPreview`，回 `impactPreview` 只认自己发的那个 `requestId`（回复是广播；连点只认最后一下）。
 * 前端只画、什么都不记；关掉（× / Esc / 点开原文件）就丢掉面板。
 */
import { clear, el as mk, maybeById, setHidden } from '../dom';
import { IMPACT_LIMIT } from '../protocol';
import type { ImpactArchive, ImpactGroup, ImpactHit, ImpactReport, ImpactTarget, OutMessage } from '../protocol';
import { linkBtn } from './buttons';
import { closeBriefPreview } from './briefPreview';
import { closeCheckpoints } from './checkpoints';
import { closeForm } from './form';
import { el } from './refs';
import { closeSlicePreview } from './slicePreview';
import { openPath, vscode } from './store';

type ImpactPreviewMessage = Extract<OutMessage, { type: 'impactPreview' }>;

interface Panel {
  root: HTMLElement;
  body: HTMLElement;
  afterInput: HTMLInputElement;
  limitInput: HTMLInputElement;
  target: ImpactTarget;
  label: string;
  requestId: string;
}

let panel: Panel | null = null;
let seq = 0;

const ARCHIVE_KIND_LABEL: Record<ImpactArchive['kind'], string> = {
  character: '角色卡',
  lore: '设定',
  global: '全文大纲',
};

/** 章节、细纲、角色、设定行右键「查看改动影响」。`label` 只用在弹窗标题上。 */
export function openImpactPreview(target: ImpactTarget, label: string): void {
  closeForm();
  closeCheckpoints();
  closeBriefPreview();
  closeSlicePreview();

  const root = mk('div', 'bp-panel ip-panel');
  root.appendChild(
    mk(
      'p',
      'hint bp-lead',
      '只读分析，不自动改稿、不调模型，与 MCP impact 口径一致。按结构化细纲与档案识别关联，点击任意条目可直接打开原文件。'
    )
  );

  const controls = mk('div', 'bp-summary ip-controls');
  const afterWrap = mk('label', 'ip-field');
  afterWrap.appendChild(mk('span', undefined, '只看第'));
  const afterInput = mk('input', 'ip-num ip-after') as HTMLInputElement;
  afterInput.type = 'number';
  afterInput.min = '0';
  afterInput.value = String(target.kind === 'chapter' || target.kind === 'plot' ? Math.max(0, target.no ?? 0) : 0);
  afterWrap.append(afterInput, mk('span', undefined, '章之后'));

  const limitWrap = mk('label', 'ip-field');
  limitWrap.appendChild(mk('span', undefined, '每组上限'));
  const limitInput = mk('input', 'ip-num ip-limit') as HTMLInputElement;
  limitInput.type = 'number';
  limitInput.min = '1';
  limitInput.value = String(IMPACT_LIMIT);
  limitWrap.append(limitInput, mk('span', undefined, '条'));

  const onEnter = (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      request();
    }
  };
  afterInput.addEventListener('keydown', onEnter);
  limitInput.addEventListener('keydown', onEnter);

  const refresh = linkBtn('刷新', () => request());
  refresh.title = '按当前条件照磁盘现状重新计算';
  controls.append(afterWrap, limitWrap, refresh);

  const body = mk('div', 'ip-body');
  root.append(controls, body);

  panel = { root, body, afterInput, limitInput, target, label, requestId: '' };
  el.providerModalTitle.textContent = `改动影响 · ${label}`;
  clear(el.providerModalBody);
  el.providerModalBody.appendChild(root);
  setHidden(el.providerModal, false);
  request();
}

/** × / Esc / 打开原文件：丢掉面板。这一层已经被别人占了的话只丢自己的状态，不去藏别人的弹窗。 */
export function closeImpactPreview(): void {
  if (!panel) {
    return;
  }
  const mine = owns();
  panel = null;
  if (mine) {
    setHidden(el.providerModal, true);
    clear(el.providerModalBody);
  }
}

function owns(): boolean {
  return (
    !!panel && panel.root.isConnected && el.providerModalBody.contains(panel.root) && !el.providerModal.classList.contains('hidden')
  );
}

/** 遮罩上的 × 与 Esc（合并视图盖在上面时 Esc 不归这里；输入法组字时的 Esc 是输入法的）。 */
export function installImpactPreview(): void {
  el.providerModalClose.addEventListener('click', () => closeImpactPreview());
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !panel || e.isComposing || e.keyCode === 229) {
      return;
    }
    const merge = maybeById('mergeModal');
    if (merge && !merge.classList.contains('hidden')) {
      return;
    }
    closeImpactPreview();
  });
}

function request(): void {
  if (!panel) {
    return;
  }
  const after = Number(panel.afterInput.value);
  const limit = Number(panel.limitInput.value);
  clear(panel.body);
  if (!Number.isInteger(after) || after < 0) {
    panel.body.appendChild(mk('p', 'hint bp-status bp-error', '起始章号要是 ≥ 0 的整数。'));
    return;
  }
  if (!Number.isInteger(limit) || limit < 1) {
    panel.body.appendChild(mk('p', 'hint bp-status bp-error', '每组上限要是 ≥ 1 的整数。'));
    return;
  }
  seq += 1;
  panel.requestId = `impact-${Date.now().toString(36)}-${seq}`;
  panel.body.appendChild(mk('p', 'hint bp-status', `正在分析「${panel.label}」的改动影响…`));
  vscode.postMessage({
    type: 'requestImpactPreview',
    requestId: panel.requestId,
    target: panel.target,
    after,
    limit,
  });
}

/** 收 `impactPreview`：只认自己正开着、最后发的那一个。 */
export function renderImpactPreview(msg: ImpactPreviewMessage): void {
  if (!owns()) {
    panel = null;
    return;
  }
  const p = panel!;
  if (msg.requestId !== p.requestId) {
    return;
  }
  clear(p.body);
  if (!msg.report) {
    p.body.appendChild(mk('p', 'hint bp-status bp-error', msg.error ?? '没算出改动影响。'));
    p.body.appendChild(linkBtn('再试一次', () => request()));
    return;
  }
  build(p.body, msg.report);
}

function build(root: HTMLElement, r: ImpactReport): void {
  if (r.warnings.length > 0) {
    const box = mk('div', 'ip-warnings');
    const ul = mk('ul');
    for (const w of r.warnings) {
      ul.appendChild(mk('li', undefined, w));
    }
    box.appendChild(ul);
    root.appendChild(box);
  }

  if (r.links.length > 0) {
    root.appendChild(mk('p', 'hint ip-links', `关联范围：${r.links.join('；')}`));
  }

  const writtenTotal = r.written.items.length + r.written.dropped;
  const plannedTotal = r.planned.items.length + r.planned.dropped;
  const archiveTotal = r.archives.items.length + r.archives.dropped;
  root.appendChild(
    mk(
      'div',
      'ip-summary',
      `已写正文 ${writtenTotal} 章 · 计划细纲 ${plannedTotal} 章 · 相关档案 ${archiveTotal} 份 · 只看第 ${r.after} 章之后`
    )
  );

  root.appendChild(
    buildHitGroup('ip-written', '已写正文（只读核对）', r.written, r.limit, '没有命中的已写正文。')
  );
  root.appendChild(
    buildHitGroup('ip-planned', '计划细纲（可先调整）', r.planned, r.limit, '没有命中的计划细纲。')
  );
  root.appendChild(buildArchiveGroup(r.archives, r.limit));
  root.appendChild(buildBlindGroup(r));
}

function buildHitGroup(
  cls: string,
  title: string,
  group: ImpactGroup<ImpactHit>,
  limit: number,
  emptyText: string
): HTMLElement {
  const box = mk('div', `bp-group ip-group ${cls}`);
  const total = group.items.length + group.dropped;
  const strongCount = group.items.filter((h) => h.strong).length;
  const weakCount = group.items.length - strongCount;
  const headText =
    group.items.length > 0
      ? group.dropped > 0
        ? `${title} · 共 ${total} 章（已展示 ${group.items.length} 章：直接关联 ${strongCount} · 弱关联 ${weakCount}）`
        : `${title} · ${total} 章（直接关联 ${strongCount} · 弱关联 ${weakCount}）`
      : `${title} · 0 章`;
  box.appendChild(mk('div', 'bp-group-head', headText));

  if (group.items.length === 0) {
    box.appendChild(mk('p', 'hint bp-empty', emptyText));
    return box;
  }

  const list = mk('div', 'ip-list');
  for (const h of group.items) {
    const btn = mk('button', `ip-item ${h.strong ? 'is-strong' : 'is-weak'}`) as HTMLButtonElement;
    btn.type = 'button';
    btn.dataset.relPath = h.relPath;
    btn.dataset.strength = h.strong ? 'strong' : 'weak';
    btn.title = `打开 ${h.relPath}`;
    btn.addEventListener('click', () => {
      openPath(h.relPath);
      closeImpactPreview();
    });

    const head = mk('div', 'ip-item-head');
    head.appendChild(mk('span', 'ip-item-title', `第 ${h.no} 章${h.title ? `《${h.title}》` : ''}`));

    const badges = mk('span', 'ip-badges');
    badges.appendChild(mk('span', `ip-badge ${h.strong ? 'is-strong' : 'is-weak'}`, h.strong ? '直接关联' : '弱关联'));
    badges.appendChild(mk('span', 'ip-badge is-state', h.state));
    head.appendChild(badges);
    head.appendChild(mk('span', 'ip-open', '打开'));
    btn.appendChild(head);

    if (h.reasons.length > 0) {
      const reasons = mk('ul', 'ip-reasons');
      for (const reason of h.reasons) {
        reasons.appendChild(mk('li', undefined, reason));
      }
      btn.appendChild(reasons);
    }
    list.appendChild(btn);
  }
  box.appendChild(list);

  if (group.dropped > 0) {
    box.appendChild(
      mk(
        'p',
        'hint ip-dropped',
        `另有 ${group.dropped} 章未列出（每组上限 ${limit} 条，结果已截断；可调大每组上限或提高起始章号）。`
      )
    );
  }
  return box;
}

function buildArchiveGroup(group: ImpactGroup<ImpactArchive>, limit: number): HTMLElement {
  const box = mk('div', 'bp-group ip-group ip-archives');
  const total = group.items.length + group.dropped;
  box.appendChild(mk('div', 'bp-group-head', `相关档案与水位滞后 · ${total} 份`));

  if (group.items.length === 0) {
    box.appendChild(mk('p', 'hint bp-empty', '没有关联或滞后的档案。'));
    return box;
  }

  const list = mk('div', 'ip-list');
  for (const a of group.items) {
    const btn = mk('button', 'ip-item is-archive') as HTMLButtonElement;
    btn.type = 'button';
    btn.dataset.relPath = a.relPath;
    btn.title = `打开 ${a.relPath}`;
    btn.addEventListener('click', () => {
      openPath(a.relPath);
      closeImpactPreview();
    });

    const head = mk('div', 'ip-item-head');
    head.appendChild(mk('span', 'ip-item-title', a.label));
    const badges = mk('span', 'ip-badges');
    badges.appendChild(mk('span', 'ip-badge is-archive', ARCHIVE_KIND_LABEL[a.kind]));
    head.appendChild(badges);
    head.appendChild(mk('span', 'ip-open', '打开'));
    btn.appendChild(head);

    if (a.note) {
      btn.appendChild(mk('div', 'ip-note', a.note));
    }
    list.appendChild(btn);
  }
  box.appendChild(list);

  if (group.dropped > 0) {
    box.appendChild(
      mk('p', 'hint ip-dropped', `另有 ${group.dropped} 份档案未列出（每组上限 ${limit} 条，结果已截断；可调大每组上限）。`)
    );
  }
  return box;
}

function buildBlindGroup(r: ImpactReport): HTMLElement {
  const box = mk('div', 'bp-group ip-group ip-blind');
  box.appendChild(mk('div', 'bp-group-head', '局限与盲区说明'));
  const notes: string[] = [
    '仅按结构化细纲与档案识别关联，不包含正文中未写入细纲的隐含提及（如回忆、旁白、代称等）。',
  ];
  if (r.blind.missingPlots && r.blind.missingPlots.length > 0) {
    notes.push(`以下已写章节缺少细纲，无法按细纲识别关联：第 ${r.blind.missingPlots.join('、')} 章。`);
  }
  if (r.blind.facts > 0) {
    notes.push(`涉及连续性事实 ${r.blind.facts} 条（上述章节中已含，可打开对应细纲核对原句）。`);
  }
  if (r.blind.keywords.length > 0) {
    notes.push(`正文里的隐含提及建议用全书查找补搜，参考关键词：${r.blind.keywords.join('、')}`);
  } else {
    notes.push('如需排查正文里的隐含提及，请使用全书查找补搜。');
  }
  const ul = mk('ul');
  for (const n of notes) {
    ul.appendChild(mk('li', undefined, n));
  }
  box.appendChild(ul);
  return box;
}
