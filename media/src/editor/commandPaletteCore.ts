/**
 * 命令面板（`quickOpen.ts` 的命令模式，Ctrl+K）的纯逻辑：把菜单摊成命令、按输入找命令。零 DOM，view.js（`view/menubar.ts`
 * 摊「≡」四份菜单）与 editor.js（摊标题栏的「▾」「⋯」）都打包它。
 *
 * **命令从菜单的数据现生成，不另写一份清单**：菜单项增减、改名、置灰的条件变了，命令面板跟着变。
 */
import type { PaletteCommand } from '../globals';
import type { MenuEntry } from '../view/menubar';

/**
 * 一份菜单摊成命令：分隔线、「文件 / 编辑……」这种只是展开另一份菜单的项不算；子菜单里的每一项各是一条，位置写上父项的名字；
 * 一组的小标题（「布局」）跟到下一条分隔线为止，写进位置。没有 `run` 的项交给 `runAction`（菜单那张 `action` 表）。
 */
export function flattenMenu(
  entries: readonly MenuEntry[],
  path: readonly string[],
  runAction?: (action: string, arg?: string) => void
): PaletteCommand[] {
  const out: PaletteCommand[] = [];
  let group: string | undefined;
  const at = (...more: (string | undefined)[]) => [...path, ...(group ? [group] : []), ...more.filter((s): s is string => !!s)];
  for (const entry of entries) {
    if (entry.label === 'sep') {
      group = undefined;
      continue;
    }
    if (entry.heading) {
      group = entry.label;
      continue;
    }
    if (entry.menu) {
      continue;
    }
    if (entry.submenu) {
      for (const sub of entry.submenu) {
        const run = sub.run ?? (sub.action && runAction ? () => runAction(sub.action!, sub.arg) : undefined);
        if (!run) {
          continue;
        }
        out.push({
          label: sub.label,
          path: at(entry.label),
          disabled: !!(entry.disabled || sub.disabled),
          ...(sub.checked !== undefined ? { checked: sub.checked } : {}),
          ...(sub.detail ? { detail: sub.detail } : {}),
          run,
        });
      }
      continue;
    }
    const run = entry.run ?? (entry.action && runAction ? () => runAction(entry.action!) : undefined);
    if (!run) {
      continue;
    }
    out.push({
      label: entry.label,
      path: at(),
      disabled: !!entry.disabled,
      ...(entry.checked !== undefined ? { checked: entry.checked } : {}),
      ...(entry.kbd ? { kbd: entry.kbd } : {}),
      ...(entry.note ? { note: entry.note } : {}),
      ...(entry.detail ? { detail: entry.detail } : {}),
      run,
    });
  }
  return out;
}

/**
 * 同一个名字只留第一条：「存档点…」「历史版本…」既在「≡ → 文件」里又在标题栏的「⋯」里，做的是同一件事。
 * 先给的（「≡」那几份）留下。
 */
export function dedupeCommands(commands: readonly PaletteCommand[]): PaletteCommand[] {
  const seen = new Set<string>();
  const out: PaletteCommand[] = [];
  for (const c of commands) {
    const key = c.label.replace(/[…\s]+$/u, '');
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(c);
  }
  return out;
}

export interface CommandHit {
  command: PaletteCommand;
  /** 名字里命中的字的下标（画 `<mark>`）。 */
  labelHits: number[];
}

/** 名字里按顺序找得到这几个字（不必挨着）：返回下标；找不到返回 null。 */
function subsequence(text: string, query: string): number[] | null {
  const hits: number[] = [];
  let from = 0;
  for (const ch of query) {
    const at = text.indexOf(ch, from);
    if (at < 0) {
      return null;
    }
    hits.push(at);
    from = at + 1;
  }
  return hits;
}

/**
 * 按输入找命令。输入按空白切成几段，每一段都得找得到（名字里挨着、位置里挨着，或名字里按顺序找得到那几个字）；
 * 名字开头就是它的排最前，名字里挨着的其次，只在位置（「视图 › 布局」）里的再次，零散的最后；同分照菜单上的先后。
 * 空输入原样全列。大小写不分。
 */
export function searchCommands(commands: readonly PaletteCommand[], query: string): CommandHit[] {
  const tokens = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  if (tokens.length === 0) {
    return commands.map((command) => ({ command, labelHits: [] }));
  }
  const scored: { hit: CommandHit; score: number; order: number }[] = [];
  commands.forEach((command, order) => {
    const label = command.label.toLowerCase();
    const where = command.path.join(' ').toLowerCase();
    let score = 0;
    const hits = new Set<number>();
    for (const token of tokens) {
      const at = label.indexOf(token);
      if (at === 0) {
        score += 100;
      } else if (at > 0) {
        score += 60 - Math.min(at, 30);
      } else if (where.includes(token)) {
        score += 30;
        continue;
      } else {
        const loose = subsequence(label, token);
        if (!loose) {
          return;
        }
        score += 10;
        loose.forEach((i) => hits.add(i));
        continue;
      }
      for (let i = 0; i < token.length; i++) {
        hits.add(at + i);
      }
    }
    scored.push({ hit: { command, labelHits: [...hits].sort((a, b) => a - b) }, score, order });
  });
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.map((s) => s.hit);
}

/** 命令面板的输入以 `>` 开头（VS Code 的老规矩）：去掉它之后才是要找的字。 */
export const COMMAND_PREFIX = '>';

export function isCommandQuery(value: string): boolean {
  return value.trimStart().startsWith(COMMAND_PREFIX);
}

export function commandQueryText(value: string): string {
  return value.trimStart().slice(COMMAND_PREFIX.length);
}
