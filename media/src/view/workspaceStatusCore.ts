/**
 * 工程、连接、保存、同步与候选稿可见范围的纯状态聚合（零 DOM 依赖，可单测）。
 *
 * 严格遵守以下边界：
 * - 只展示脱敏后的服务来源（protocol + host），绝不暴露 token、查询参数、凭据或路径；
 * - 无法确认的信息一律标「未知」，绝不把缺失的协议字段或旧服务未下发 `candidateIndex` 误报成「无候选稿」；
 * - 尚未收到服务端保存回执的修改（保存中 / 超时 / 断线等待回执 / 未保存 / 冲突）绝不标成「已保存」；
 * - 只做事实展示，不自动切换服务、不自动复制稿件。
 */
import type { ConnectionPhase, SaveOverview } from '../globals';
import type { CandidateReviewIndex, ChapterIndexEntry, GitSyncStatus, ProjectTree } from '../protocol';

export type EndpointKind = 'local' | 'remote' | 'unknown';
export type StatusTone = 'ok' | 'warn' | 'error' | 'muted';

export interface EndpointLocation {
  protocol?: string;
  host?: string;
  hostname?: string;
}

export interface EndpointInfo {
  kind: EndpointKind;
  /** '本机' | '远程' | '未知' */
  label: string;
  /** 脱敏后的 `protocol//host`，不含用户名密码、路径、查询参数、hash 或 token。 */
  origin: string | null;
  detail: string;
}

export interface ChapterSyncInput {
  initialized: boolean;
  chapterCount: number;
  summarizedCount: number;
  staleCount: number;
  plotCount: number;
}

export interface WorkspaceStatusInput {
  location?: EndpointLocation | null;
  /** Android 壳通过 `NovelForgeShell.serverMode()` 提供的只读模式：`'local'` | `'remote'`。 */
  shellMode?: string | null;
  workspacesReceived: boolean;
  hasWorkspace: boolean;
  projectName: string | null;
  projectRoot: string | null;
  connectionPhase: ConnectionPhase | 'unknown';
  save: SaveOverview | null;
  chapterSync: ChapterSyncInput | null;
  gitSyncReceived: boolean;
  gitSync: GitSyncStatus | null;
  /** 当前工程是否已收到过服务端下发的 `candidateIndex` 消息（旧服务未下发时为 false）。 */
  candidateReceived: boolean;
  candidateIndex?: CandidateReviewIndex | null;
  candidateError?: string | null;
}

export interface StatusRow {
  key: 'endpoint' | 'project' | 'connection' | 'save' | 'chapterSync' | 'gitSync' | 'candidate';
  label: string;
  value: string;
  tone: StatusTone;
  /** 次级只读信息（如完整工程路径、脱敏服务地址），需等宽展示时置 mono=true。 */
  secondary?: string;
  mono?: boolean;
  note?: string;
}

export interface WorkspaceStatusView {
  endpoint: EndpointInfo;
  pill: {
    text: string;
    tone: StatusTone;
    alert: boolean;
    tooltip: string;
  };
  rows: StatusRow[];
  candidateScopeNote: string;
}

export const CANDIDATE_SCOPE_NOTE =
  '候选稿只保存在当前所连服务的工程目录（.novelwarden/candidates/）内：连同一服务的窗口可见，另一台设备的本机副本不可见，Git 拉取也不会同步候选稿。';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return LOOPBACK_HOSTS.has(lower) || lower.endsWith('.localhost');
}

/**
 * 脱敏服务地址：只保留 `http(s)://host[:port]`，严格剥离用户名密码、路径、查询参数、hash 与任何 token。
 * 非 HTTP(S) 协议或格式非法时返回 null。
 */
export function sanitizeOrigin(loc?: EndpointLocation | string | null): string | null {
  if (!loc) {
    return null;
  }
  try {
    let url: URL;
    if (typeof loc === 'string') {
      url = new URL(loc);
    } else {
      const protocol = (loc.protocol ?? '').trim().toLowerCase();
      const host = (loc.host ?? loc.hostname ?? '').trim();
      if ((protocol !== 'http:' && protocol !== 'https:') || !host) {
        return null;
      }
      // 若传入了带凭据、路径或查询串的脏串，只允许合法 URL 解析后取 protocol + host（不含 username/password/pathname/search/hash）。
      url = new URL(`${protocol}//${host}`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null;
    }
    if (!url.host) {
      return null;
    }
    return `${url.protocol}//${url.host}`;
  } catch {
    return null;
  }
}

/** 识别当前是本机服务、远程服务还是未知。优先采信 Android 壳显式上报的 `serverMode`，其次按脱敏主机判断。 */
export function classifyEndpoint(loc?: EndpointLocation | string | null, shellMode?: string | null): EndpointInfo {
  const origin = sanitizeOrigin(loc);
  const mode = (shellMode ?? '').trim().toLowerCase();
  if (mode === 'local') {
    return {
      kind: 'local',
      label: '本机',
      origin,
      detail: origin ? `Android 本机内置服务（${origin}）` : 'Android 本机内置服务',
    };
  }
  if (mode === 'remote') {
    return {
      kind: 'remote',
      label: '远程',
      origin,
      detail: origin ? `Android 远程连接（${origin}）` : 'Android 远程连接',
    };
  }
  if (origin) {
    const hostname = new URL(origin).hostname;
    if (isLoopbackHost(hostname)) {
      return {
        kind: 'local',
        label: '本机',
        origin,
        detail: `本机服务（${origin}）`,
      };
    }
    return {
      kind: 'remote',
      label: '远程',
      origin,
      detail: `远程服务（${origin}）`,
    };
  }
  return {
    kind: 'unknown',
    label: '未知',
    origin: null,
    detail: '无法确认当前是本机还是远程服务',
  };
}

/** 从工程树提取章节同步汇总。 */
export function chapterSyncFromTree(tree: ProjectTree): ChapterSyncInput {
  return {
    initialized: tree.initialized,
    chapterCount: tree.chapterCount,
    summarizedCount: tree.summarizedCount,
    staleCount: tree.staleCount,
    plotCount: tree.plotCount,
  };
}

/** 从轻量章节索引提取章节同步汇总（`project` 尚未到达时的回退）。 */
export function chapterSyncFromIndex(chapters: ChapterIndexEntry[], initialized = true): ChapterSyncInput {
  let chapterCount = 0;
  let summarizedCount = 0;
  let staleCount = 0;
  for (const ch of chapters) {
    if (ch.stage === 'synced') {
      chapterCount++;
      summarizedCount++;
    } else if (ch.stage === 'unsynced') {
      chapterCount++;
      staleCount++;
    }
  }
  return {
    initialized,
    chapterCount,
    summarizedCount,
    staleCount,
    plotCount: chapters.length,
  };
}

function clock(ms: number): string {
  const at = new Date(ms);
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
}

function basenameOf(root: string): string {
  const trimmed = root.replace(/[\\/]+$/, '');
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? trimmed;
}

function buildProjectRow(input: WorkspaceStatusInput): StatusRow {
  const name = input.projectName?.trim() || (input.projectRoot ? basenameOf(input.projectRoot) : '');
  const root = input.projectRoot?.trim() || '';
  if (!input.workspacesReceived && !input.hasWorkspace && !name && !root) {
    return {
      key: 'project',
      label: '当前工程',
      value: '未知',
      tone: 'muted',
      note: '尚未收到服务端下发的工程信息。',
    };
  }
  if (!input.hasWorkspace) {
    return {
      key: 'project',
      label: '当前工程',
      value: '未打开工程',
      tone: 'muted',
      note: '当前窗口未绑定任何小说工程目录。',
    };
  }
  return {
    key: 'project',
    label: '当前工程',
    value: name || '未知',
    tone: root ? 'ok' : 'warn',
    secondary: root || '路径未知（服务未提供工程根路径）',
    mono: true,
    note: '同名书请核对完整路径；只有连接同一服务且路径一致时，才对应同一份磁盘工程。',
  };
}

function buildConnectionRow(phase: ConnectionPhase | 'unknown'): StatusRow {
  switch (phase) {
    case 'connected':
      return {
        key: 'connection',
        label: '连接状态',
        value: '已连接',
        tone: 'ok',
        note: '与当前服务保持实时连接。',
      };
    case 'reconnecting':
      return {
        key: 'connection',
        label: '连接状态',
        value: '已断开，正在重连',
        tone: 'error',
        note: '断线期间发出的保存尚未收到服务端回执，切回前台或网络恢复后会自动重连并继续同步。',
      };
    case 'loginExpired':
      return {
        key: 'connection',
        label: '连接状态',
        value: '登录已失效',
        tone: 'error',
        note: '需重新登录后才能继续保存或同步。',
      };
    case 'connecting':
      return {
        key: 'connection',
        label: '连接状态',
        value: '正在连接…',
        tone: 'warn',
        note: '正在与当前服务建立实时连接。',
      };
    default:
      return {
        key: 'connection',
        label: '连接状态',
        value: '未知',
        tone: 'muted',
        note: '当前环境未上报实时连接状态。',
      };
  }
}

function buildSaveRow(input: WorkspaceStatusInput): StatusRow {
  if (!input.hasWorkspace) {
    return {
      key: 'save',
      label: '保存状态',
      value: '未打开工程',
      tone: 'muted',
    };
  }
  const save = input.save;
  if (!save || !save.available) {
    return {
      key: 'save',
      label: '保存状态',
      value: '未知',
      tone: 'muted',
      note: '当前环境无法读取编辑器保存回执状态。',
    };
  }
  if (save.savingLostCount > 0) {
    return {
      key: 'save',
      label: '保存状态',
      value: `已断线，${save.savingLostCount} 份等待回执`,
      tone: 'error',
      note: '保存请求尚未收到服务端回执，不能确认已落盘；编辑器内容仍在，重连后会自动发出。',
    };
  }
  if (save.savingSlowCount > 0) {
    return {
      key: 'save',
      label: '保存状态',
      value: `${save.savingSlowCount} 份等待回执（超时未回音）`,
      tone: 'warn',
      note: '保存请求发出后较久未收到服务端回执，尚未确认落盘。',
    };
  }
  if (save.savingCount > 0) {
    return {
      key: 'save',
      label: '保存状态',
      value: `${save.savingCount} 份保存中，等待回执`,
      tone: 'warn',
      note: '保存请求已发出，收到服务端回执前不会标为已保存。',
    };
  }
  if (save.conflictCount > 0) {
    return {
      key: 'save',
      label: '保存状态',
      value: `${save.conflictCount} 份存在磁盘冲突`,
      tone: 'error',
      note: '磁盘版本与当前编辑内容不一致，请在编辑器冲突条中处理。',
    };
  }
  if (save.goneCount > 0) {
    return {
      key: 'save',
      label: '保存状态',
      value: `${save.goneCount} 份磁盘文件已不存在`,
      tone: 'error',
      note: '原路径上的文件已被删除或改名，手动保存时会提示确认。',
    };
  }
  if (save.dirtyCount > 0) {
    return {
      key: 'save',
      label: '保存状态',
      value: `${save.dirtyCount} 份有未保存修改`,
      tone: 'warn',
      note: '修改仅留在当前窗口编辑器中，尚未写回服务端磁盘。',
    };
  }
  if (save.openCount === 0) {
    return {
      key: 'save',
      label: '保存状态',
      value: '无打开文件',
      tone: 'muted',
      note: '当前没有打开中的编辑标签。',
    };
  }
  return {
    key: 'save',
    label: '保存状态',
    value: save.lastSavedAt !== undefined ? `已保存（最近 ${clock(save.lastSavedAt)}）` : '已保存',
    tone: 'ok',
    note: save.autoSave
      ? '全部已打开文件均已与服务端磁盘一致（自动保存已开启）。'
      : '全部已打开文件均已与服务端磁盘一致。',
  };
}

function buildChapterSyncRow(input: WorkspaceStatusInput): StatusRow {
  if (!input.hasWorkspace) {
    return {
      key: 'chapterSync',
      label: '章节同步',
      value: '未打开工程',
      tone: 'muted',
    };
  }
  const sync = input.chapterSync;
  if (!sync) {
    return {
      key: 'chapterSync',
      label: '章节同步',
      value: '未知',
      tone: 'muted',
      note: '尚未收到服务端章节同步索引。',
    };
  }
  if (!sync.initialized) {
    return {
      key: 'chapterSync',
      label: '章节同步',
      value: '未初始化工程',
      tone: 'muted',
      note: '当前目录尚未完成 Novelwarden 工程初始化。',
    };
  }
  if (sync.plotCount === 0 && sync.chapterCount === 0) {
    return {
      key: 'chapterSync',
      label: '章节同步',
      value: '暂无章节',
      tone: 'muted',
    };
  }
  if (sync.staleCount > 0) {
    return {
      key: 'chapterSync',
      label: '章节同步',
      value: `已同步 ${sync.summarizedCount} 章 · 待同步 ${sync.staleCount} 章`,
      tone: 'warn',
      note: '待同步表示正文已修改，尚未反向同步到细纲与设定。',
    };
  }
  const emptyCount = Math.max(0, sync.plotCount - sync.chapterCount);
  return {
    key: 'chapterSync',
    label: '章节同步',
    value: `已同步 ${sync.summarizedCount} / ${sync.chapterCount} 章`,
    tone: sync.chapterCount > 0 ? 'ok' : 'muted',
    note: emptyCount > 0 ? `另有 ${emptyCount} 章仅建细纲、尚未写正文。` : '全部已写章节均已同步。',
  };
}

function buildGitSyncRow(input: WorkspaceStatusInput): StatusRow {
  const scopeNote = 'Git 仅同步已跟踪的正文与工程文件，不会同步候选稿。';
  if (!input.hasWorkspace) {
    return {
      key: 'gitSync',
      label: 'Git 同步',
      value: '未打开工程',
      tone: 'muted',
      note: scopeNote,
    };
  }
  if (!input.gitSyncReceived || !input.gitSync) {
    return {
      key: 'gitSync',
      label: 'Git 同步',
      value: '未知',
      tone: 'muted',
      note: `尚未收到服务端 Git 同步状态。${scopeNote}`,
    };
  }
  const g = input.gitSync;
  const map: Record<GitSyncStatus['phase'], { value: string; tone: StatusTone }> = {
    off: { value: '已关闭', tone: 'muted' },
    idle: { value: '空闲', tone: 'ok' },
    synced: { value: '已同步', tone: 'ok' },
    syncing: { value: '正在同步…', tone: 'warn' },
    pending: { value: '有待提交改动', tone: 'warn' },
    localOnly: { value: '仅本地提交（无远端）', tone: 'warn' },
    notRepo: { value: '非 Git 仓库', tone: 'warn' },
    subdir: { value: '位于父仓库子目录', tone: 'warn' },
    conflict: { value: '存在 Git 冲突', tone: 'error' },
    error: { value: 'Git 同步出错', tone: 'error' },
  };
  const mapped = map[g.phase] ?? { value: '未知', tone: 'muted' as StatusTone };
  const label = g.label?.trim() || mapped.value;
  return {
    key: 'gitSync',
    label: 'Git 同步',
    value: label,
    tone: mapped.tone,
    ...(g.detail ? { secondary: g.detail } : {}),
    note: scopeNote,
  };
}

function buildCandidateRow(input: WorkspaceStatusInput): StatusRow {
  if (!input.hasWorkspace) {
    return {
      key: 'candidate',
      label: '候选稿状态',
      value: '未打开工程',
      tone: 'muted',
      note: CANDIDATE_SCOPE_NOTE,
    };
  }
  if (!input.candidateReceived) {
    return {
      key: 'candidate',
      label: '候选稿状态',
      value: '未知（当前服务未提供候选稿索引）',
      tone: 'warn',
      note: CANDIDATE_SCOPE_NOTE,
    };
  }
  if (input.candidateError && !input.candidateIndex) {
    return {
      key: 'candidate',
      label: '候选稿状态',
      value: '读取失败',
      tone: 'error',
      secondary: input.candidateError,
      note: CANDIDATE_SCOPE_NOTE,
    };
  }
  const idx = input.candidateIndex;
  if (!idx) {
    return {
      key: 'candidate',
      label: '候选稿状态',
      value: '未知',
      tone: 'warn',
      note: CANDIDATE_SCOPE_NOTE,
    };
  }
  if (!idx.initialized) {
    return {
      key: 'candidate',
      label: '候选稿状态',
      value: '工程未初始化（尚无候选稿目录）',
      tone: 'muted',
      note: CANDIDATE_SCOPE_NOTE,
    };
  }
  const openCount = idx.openCount;
  const ambiguousCount = idx.ambiguous.length;
  const damagedCount = idx.damaged.length;
  if (openCount > 0) {
    const extras: string[] = [];
    if (ambiguousCount > 0) {
      extras.push(`含 ${ambiguousCount} 份待核对`);
    }
    if (damagedCount > 0) {
      extras.push(`${damagedCount} 份损坏`);
    }
    return {
      key: 'candidate',
      label: '候选稿状态',
      value: `${openCount} 份待审${extras.length > 0 ? `（${extras.join('，')}）` : ''}`,
      tone: 'warn',
      note: CANDIDATE_SCOPE_NOTE,
    };
  }
  if (damagedCount > 0) {
    return {
      key: 'candidate',
      label: '候选稿状态',
      value: `0 份待审 · ${damagedCount} 份损坏`,
      tone: 'error',
      note: CANDIDATE_SCOPE_NOTE,
    };
  }
  return {
    key: 'candidate',
    label: '候选稿状态',
    value: '当前无待审候选稿（0 份）',
    tone: 'ok',
    note: CANDIDATE_SCOPE_NOTE,
  };
}

function buildPill(
  endpoint: EndpointInfo,
  input: WorkspaceStatusInput,
  projectRow: StatusRow,
  connectionRow: StatusRow,
  saveRow: StatusRow
): WorkspaceStatusView['pill'] {
  let suffix = '';
  let tone: StatusTone = 'muted';
  let alert = false;

  if (input.connectionPhase === 'loginExpired') {
    suffix = '登录失效';
    tone = 'error';
    alert = true;
  } else if (input.connectionPhase === 'reconnecting') {
    suffix = '已断线';
    tone = 'error';
    alert = true;
  } else if (input.connectionPhase === 'connecting') {
    suffix = '连接中';
    tone = 'warn';
  } else if (input.save?.available && input.save.savingLostCount > 0) {
    suffix = '等待回执';
    tone = 'error';
    alert = true;
  } else if (input.save?.available && (input.save.conflictCount > 0 || input.save.goneCount > 0)) {
    suffix = '需处理';
    tone = 'error';
    alert = true;
  } else if (input.save?.available && (input.save.savingSlowCount > 0 || input.save.savingCount > 0)) {
    suffix = '保存中';
    tone = 'warn';
  } else if (input.save?.available && input.save.dirtyCount > 0) {
    suffix = '未保存';
    tone = 'warn';
  } else if (input.connectionPhase === 'connected') {
    suffix = '已连接';
    tone = endpoint.kind === 'unknown' ? 'muted' : 'ok';
  }

  const text = suffix ? `${endpoint.label} · ${suffix}` : endpoint.label;
  const lines = [
    `连接位置：${endpoint.detail}`,
    `当前工程：${projectRow.value}${projectRow.secondary ? `（${projectRow.secondary}）` : ''}`,
    `连接状态：${connectionRow.value}`,
    `保存状态：${saveRow.value}`,
    '点击查看完整工程、同步与候选稿范围说明',
  ];
  return { text, tone, alert, tooltip: lines.join('\n') };
}

/** 聚合全部可核验的工作台信息，产出状态栏胶囊与详情弹窗行。 */
export function buildWorkspaceStatus(input: WorkspaceStatusInput): WorkspaceStatusView {
  const endpoint = classifyEndpoint(input.location, input.shellMode);
  const endpointRow: StatusRow = {
    key: 'endpoint',
    label: '连接位置',
    value: endpoint.label,
    tone: endpoint.kind === 'unknown' ? 'muted' : 'ok',
    ...(endpoint.origin ? { secondary: endpoint.origin, mono: true } : {}),
    note: endpoint.detail,
  };
  const projectRow = buildProjectRow(input);
  const connectionRow = buildConnectionRow(input.connectionPhase);
  const saveRow = buildSaveRow(input);
  const chapterSyncRow = buildChapterSyncRow(input);
  const gitSyncRow = buildGitSyncRow(input);
  const candidateRow = buildCandidateRow(input);

  return {
    endpoint,
    pill: buildPill(endpoint, input, projectRow, connectionRow, saveRow),
    rows: [endpointRow, projectRow, connectionRow, saveRow, chapterSyncRow, gitSyncRow, candidateRow],
    candidateScopeNote: CANDIDATE_SCOPE_NOTE,
  };
}
