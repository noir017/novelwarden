/**
 * 一块编辑区怎么收下一份文件（`Pane.upsertFile`，从 `pane.ts` 拆出来的）：打开一份、再打开一次开着的、从另一块搬来、
 * 刷新页面之后恢复，都走这里——带来的草稿贴不贴回去、挂不挂冲突条、占哪个标签的位置、要不要切成当前的。
 *
 * 文件表、冲突表这些状态仍归 `pane.ts`，经 {@link IntakeHost} 借来用；这里自己不存东西。
 */
import { toast } from '../globals';
import type { EditorFileView, EditorOpenIntent } from '../protocol';
import { EditHistory, viewText } from './history';
import { freshView } from './paneElements';
import type { CarriedDraft, OpenFile } from './paneElements';
import { previewTabsEnabled } from './paragraphState';
import { blockAutoSave, releaseSave } from './saving';
import {
  announceActive,
  clearRecoveredSource,
  forgetClosed,
  pendingActive,
  pendingDrafts,
  persist,
  recordRecoverySource,
  refreshOtherTabs,
  takeView,
} from './store';
import type { Pane } from './store';

/** 不知道草稿是照哪一版写的（旧版本存下的备份没记）：给一个对不上任何内容的基线。空串不行，那是「强制保存」。 */
const UNKNOWN_BASE = 'unknown';

/** 冲突时暂存的那份磁盘版本。`reopen` 见 `pane.ts` 的 `conflicts`。 */
export interface DiskConflict {
  text: string;
  hash: string;
  reopen?: boolean;
}

/** 收文件时要用到的、归 `pane.ts` 管的东西。 */
export interface IntakeHost {
  pane: Pane;
  conflicts: Map<string, DiskConflict>;
  diskSeen: Map<string, string>;
  /** 作者点过「还原」、正等磁盘版回来的那几份。 */
  reloading: Set<string>;
  replaceAll(file: OpenFile, next: string): void;
  /** 这一份要被换掉了：记下它的选区与滚动。 */
  keepView(path: string): void;
  renderAll(): void;
  specialShown(): boolean;
  leaveSpecial(): void;
  /** 关掉正显示着的特殊标签之后回到这一份。 */
  returnTo(path: string): void;
}

export function createIntake(host: IntakeHost): Pane['upsertFile'] {
  const { pane, conflicts, diskSeen, reloading } = host;
  const { files } = pane;

  function upsertFile(incoming: EditorFileView, carried?: CarriedDraft, intent?: EditorOpenIntent): void {
    const existing = files.get(incoming.path);
    const pending = pendingDrafts.get(incoming.path);
    pendingDrafts.delete(incoming.path);
    // 单击打开（工程页 / 文件页的一行）且开关开着：开成临时标签。
    const wantPreview = !!intent?.preview && previewTabsEnabled();

    if (existing) {
      // 已打开。只有「还原」发起的那一次才冲掉未保存的修改；其余的（落盘后
      // 自动打开、工程页再点一次）碰上脏草稿就不动它——磁盘版变了就挂冲突条
      // 让作者自己选，没变就只是切过去。
      const reload = reloading.delete(incoming.path);
      if (reload) {
        releaseSave(incoming.path);
      }
      const dirty = existing.draft !== existing.text;
      if (reload || !dirty) {
        existing.text = incoming.text;
        existing.hash = incoming.hash;
        existing.gone = false;
        diskSeen.delete(incoming.path);
        // 「还原」也记一步撤销：作者可以退回刚才没保存的那份。
        host.replaceAll(existing, incoming.text);
        conflicts.delete(incoming.path);
        if (reload) {
          clearRecoveredSource(incoming.path);
        }
      } else if (incoming.hash !== existing.hash) {
        conflicts.set(incoming.path, { text: incoming.text, hash: incoming.hash, reopen: true });
        diskSeen.set(incoming.path, incoming.hash);
        existing.gone = false;
        blockAutoSave(incoming.path, existing.hash);
        toast(`「${existing.name}」在磁盘上已被改过，编辑器里的未保存修改保留着。`, true);
      }
      if (incoming.draftPath !== undefined) {
        existing.draftPath = incoming.draftPath;
      }
      if (incoming.kind !== undefined) {
        existing.kind = incoming.kind;
      }
      if (incoming.label !== undefined) {
        existing.label = incoming.label;
      }
      // 已经开着的被别的路子正常打开了一次（落盘后自动打开、点引文、双击那一行……）：临时标签就此转正。
      // 单击打开一份已经开着的什么都不改——不把一个固定的标签降回临时的。
      if (!intent?.preview) {
        existing.preview = false;
      }
      host.leaveSpecial();
      pane.activePath = incoming.path;
    } else {
      // 从另一块搬来的（带着草稿或撤销历史）优先；否则看刷新前存下的草稿。
      const restore = carried && (carried.draft !== undefined || carried.history) ? carried : pending;
      const file = newFile(incoming, restore);
      if (restore?.recoverySource) {
        if (file.draft === file.text) {
          // 磁盘上正好已经和恢复草稿一致，直接清理该来源。
          recordRecoverySource(file.path, restore.recoverySource);
          clearRecoveredSource(file.path);
        } else {
          recordRecoverySource(file.path, restore.recoverySource);
        }
      }
      if (restore?.local) {
        // 页面里直接搬过来的：冲突条与见过的磁盘新版照旧挂着（基线没换，它们还作数）。
        if (restore.conflict) {
          conflicts.set(file.path, restore.conflict);
        }
        if (restore.diskSeen) {
          diskSeen.set(file.path, restore.diskSeen);
        }
      }
      file.preview = previewOf(file, carried, pending, wantPreview);
      insertFile(file, slotFor(file, intent));
      forgetClosed(file.path);
      claimActivePath(incoming.path, !!pending && !carried);
    }

    host.renderAll();
    announceActive();
    persist();
    refreshOtherTabs(pane);
  }

  /**
   * 新收进来的这一份是不是临时标签。有未保存修改的一律不是；从另一块经 `editorOpen` 搬来的保持原样
   * （单击打开才保持临时，别的路子打开的转正）；「移到另一侧」搬来的转正（作者明说要它在那边）；刷新恢复、
   * 改名搬家的照存下来的那样（开关关了就不是）；其余看这一次是不是单击打开的。
   */
  function previewOf(
    file: OpenFile,
    carried: CarriedDraft | undefined,
    pending: CarriedDraft | undefined,
    wantPreview: boolean
  ): boolean {
    if (file.draft !== file.text) {
      return false;
    }
    if (carried) {
      return !carried.local && !!carried.preview && wantPreview;
    }
    if (pending?.preview !== undefined) {
      return pending.preview && previewTabsEnabled();
    }
    return wantPreview;
  }

  /**
   * 新的一份占谁的位置：
   * 1. `replace`（上一章 / 下一章）指着的那一份**没改过**就在它的位置换掉（它是临时的，新的一份接着是临时的）；
   *    改过了就另开一个标签。
   * 2. 新的一份是临时标签：这一块已有的那个临时标签被换掉（它一改就转正了，所以总是没改过的；万一改过，转正、不换）。
   * 3. 都不是：开在最后。
   */
  function slotFor(file: OpenFile, intent: EditorOpenIntent | undefined): string | undefined {
    const target = intent?.replace;
    if (target && target !== file.path) {
      const old = files.get(target);
      if (old && old.draft === old.text) {
        if (old.preview && previewTabsEnabled() && file.draft === file.text) {
          file.preview = true;
        }
        return target;
      }
    }
    if (file.preview) {
      const old = [...files.values()].find((f) => f.preview && f.path !== file.path);
      if (old && old.draft === old.text) {
        return old.path;
      }
      if (old) {
        old.preview = false;
      }
    }
    return undefined;
  }

  /** 把新的一份放进标签表：给了 `at` 就占它的位置（它被换掉，不进「最近关闭」），否则排在最后。 */
  function insertFile(file: OpenFile, at: string | undefined): void {
    if (!at || !files.has(at)) {
      files.set(file.path, file);
      return;
    }
    host.keepView(at);
    const entries = [...files.entries()];
    files.clear();
    for (const [path, f] of entries) {
      if (path === at) {
        files.set(file.path, file);
      } else if (path !== file.path) {
        files.set(path, f);
      }
    }
    conflicts.delete(at);
    diskSeen.delete(at);
    if (pane.activePath === at) {
      pane.activePath = file.path;
    }
  }

  function newFile(incoming: EditorFileView, restore?: CarriedDraft): OpenFile {
    const file: OpenFile = {
      path: incoming.path,
      name: incoming.name,
      text: incoming.text,
      hash: incoming.hash,
      draft: incoming.text,
      draftPath: incoming.draftPath,
      kind: incoming.kind,
      label: incoming.label,
      view: freshView(),
      history: new EditHistory(),
    };
    if (restore?.draft !== undefined) {
      // 刷新前的未保存草稿（或从另一块编辑区搬过来的）一律贴回去：那是作者写的字，磁盘变没变都不能丢。
      file.draft = restore.draft;
      if (!restore.moved && restore.hash !== incoming.hash && viewText(restore.draft) !== viewText(incoming.text)) {
        // 离开期间磁盘上被改过：同「页面开着时磁盘变了」一样挂冲突条让作者选。基线留着旧的那个，这时点保存会撞冲突、
        // 盖不掉磁盘上的新版；自动保存停下。（moved 是例外：文件刚改名/搬家，基线必然变了。）
        file.hash = restore.hash || UNKNOWN_BASE;
        conflicts.set(file.path, { text: incoming.text, hash: incoming.hash, reopen: true });
        diskSeen.set(file.path, incoming.hash);
        blockAutoSave(file.path, file.hash);
        toast(`「${file.name}」在离开期间被改过。你没保存的修改还在，在冲突条上选用哪一份。`, true);
      }
    }
    // 预览还是编辑：搬家、刷新恢复都照原样（⚑ 刷新恢复也记着）。
    if (restore?.markdownPreview) {
      file.markdownPreview = true;
    }
    // 搬家带来的撤销历史：内容与搬走时一字不差才接上，否则那份差异对不上位置。
    if (restore?.history && restore.historyText === file.draft) {
      file.history = restore.history;
    }
    // 页面里直接搬过来的（「移到另一侧」）：「磁盘上没了」与选区、滚动位置也接上。
    if (restore?.local) {
      file.gone = !!restore.gone;
      file.view = restore.view ? { ...restore.view } : freshView();
    }
    // 这一页里关掉过（或临时标签被换掉过）：回到关掉时的选区与滚动。内容变了的话夹进新长度（`restoreView`）。
    const seen = takeView(incoming.path);
    if (seen && !restore?.local) {
      file.view = seen;
    }
    return file;
  }

  /**
   * 恢复阶段按存下来的 active 定位，其余情况新开的就是当前的。`restoring`：这一份是刷新恢复回来的——特殊标签正显示着时
   * 不把它换下去（存下来的那一份记成「关掉特殊标签时回到它」）；作者此刻从别处打开的照常切过去。
   */
  function claimActivePath(path: string, restoring: boolean): void {
    const wanted = pendingActive.get(pane.id);
    if (restoring && host.specialShown()) {
      if (wanted === path) {
        host.returnTo(path);
        pendingActive.delete(pane.id);
      }
      return;
    }
    // 该当前的那一份已经回来了：后面陆续回来的只放上标签条，不把它顶下去。
    if (!wanted && restoring && pane.activePath) {
      return;
    }
    if (!wanted || wanted === path) {
      host.leaveSpecial();
      pane.activePath = path;
      if (wanted) {
        pendingActive.delete(pane.id);
      }
    } else if (!pane.activePath) {
      host.leaveSpecial();
      pane.activePath = path;
    }
  }

  return upsertFile;
}
