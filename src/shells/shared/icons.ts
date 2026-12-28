/**
 * 独立版工作台的图标：线框稿（docs/design/specs/2026-12-14-workbench-layout-mockup.html 的 `P`）那一套内联 SVG，
 * 24 视框、描边 1.5、`currentColor`——颜色跟着所在按钮的字色走，深 / 浅 / 护眼三套主题不必各画一份。
 *
 * 放在 shared 而不是 media：页面骨架（`standalone/page.ts` 的活动栏、状态栏）在服务端拼字符串时要用，前端
 * （`media/src/icons.ts`，编辑器标题栏、对话栏头上现造的按钮）也要用，路径只许有这一份。零 import，同 panes.ts。
 * 样式（尺寸、描边）在 `media/src/css/standalone/icons.css` 的 `.nf-icon`。
 */

export const ICON_PATHS = {
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  book: '<path d="M5 5.5A2.5 2.5 0 0 1 7.5 3H19v15H7.5A2.5 2.5 0 0 0 5 20.5z"/><path d="M5 20.5A2.5 2.5 0 0 0 7.5 23H19v-5"/><path d="M9 7.5h6M9 11h6"/>',
  user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c1-4 4-6 7-6s6 2 7 6"/>',
  lore: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5L12 12l8-4.5M12 12v9"/>',
  threads: '<path d="M3 6h5c5 0 3 12 8 12h5"/><path d="M3 18h5c5 0 3-12 8-12h5"/><path d="M3 12h18" opacity=".55"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  history: '<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1"/><path d="M3 4v4h4"/><path d="M12 8v4l3 2"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
  chat: '<path d="M4 5h16v11H9.5L5 20v-4H4z"/>',
  spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M18.5 16.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
  more: '<path d="M6 12h.01M12 12h.01M18 12h.01" stroke-width="2.6"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  down: '<path d="M7 10l5 5 5-5"/>',
  right: '<path d="M9 6l6 6-6 6"/>',
  left: '<path d="M15 6l-6 6 6 6"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
  split: '<rect x="4" y="5" width="16" height="14" rx="1"/><path d="M12 5v14"/>',
  rpanel: '<rect x="4" y="5" width="16" height="14" rx="1"/><path d="M14.5 5v14"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  warn: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h.01"/>',
  pin: '<path d="M9 4h6l-1 6 3 3H7l3-3z"/><path d="M12 13v7"/>',
  sync: '<path d="M4.5 12a7.5 7.5 0 0 1 13.2-4.9"/><path d="M19.5 12a7.5 7.5 0 0 1-13.2 4.9"/><path d="M18 3.5V7.5h-4M6 20.5v-4h4"/>',
  log: '<path d="M5 6h14M5 10h14M5 14h9M5 18h6"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  // 线框稿只画了深色那一颗；浅色、护眼两颗照同一套笔画补的。
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  contrast: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/>',
  doc: '<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5"/>',
  outline: '<path d="M5 6h14M8 10h11M8 14h11M5 18h14"/>',
  at: '<circle cx="12" cy="12" r="3.5"/><path d="M15.5 12v1.5a2.5 2.5 0 0 0 5 0V12a8.5 8.5 0 1 0-3.5 6.9"/>',
  sel: '<path d="M4 7V4h3M17 4h3v3M20 17v3h-3M7 20H4v-3"/><path d="M8 10h8M8 14h5"/>',
  send: '<path d="M4 12l16-8-6 16-2.5-6.5z"/>',
  flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
  diff: '<path d="M8 4v10M3 9h10M14 18h7"/>',
  chart: '<path d="M5 19v-6M12 19V5M19 19v-9"/>',
} as const;

export type IconName = keyof typeof ICON_PATHS;

/** 一颗图标的 SVG 字符串。`cls` 加在 `nf-icon` 后面。 */
export function iconSvg(name: IconName, cls = ''): string {
  return `<svg class="nf-icon${cls ? ` ${cls}` : ''}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICON_PATHS[name]}</svg>`;
}
