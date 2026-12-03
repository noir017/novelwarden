/**
 * 具体表单弹窗：一句话（W4）。表单本身在 form.ts。
 */
import { CONFIG_CALLS, describeCalls } from '../protocol';
import type { IdeaDefaults } from '../protocol';
import { openForm } from './form';
import { setBusy } from './state';
import { store, vscode } from './store';
import { showTab } from './tabs';

/** 一句话弹窗的默认规模。 */
const DEFAULT_TOTAL = 100;
const DEFAULT_WORDS = 3000;

/** 「30 万字」「4.5 万字」「8000 字」。 */
function totalWords(n: number): string {
  return n >= 10000 ? `${Number((n / 10000).toFixed(1))} 万字` : `${n} 字`;
}

/**
 * 「从一句话生成小说配置」。
 *
 * 提交就是一次普通的创作发送（架构层 · 生成 · 小说配置），外加 `setup`：规模以这里为准，
 * 作者这句话写进「一句话」那一节。`config.md` 已经写过东西时明说「保留原文，追加生成」
 * ——后端就是这么合的（generation/structured.ts 的 `completeConfig`）。
 *
 * 已经写了正文（`writtenThrough`）时是「照已写正文生成」：后端装配时自动带上已写正文
 * （context/builder.ts 的 `settingFromText`），那句话变成可留空的补充要求。
 */
export function openIdeaForm(defaults?: IdeaDefaults): void {
  const written = defaults?.writtenThrough ?? 0;
  const keep = defaults?.configHasContent ? '小说配置里已经写了东西：保留原文，生成的追加在后；你选过的类型、结构、视角不改。' : '';
  openForm({
    title: written > 0 ? '照已写正文生成小说配置' : '从一句话生成小说配置',
    lead:
      written > 0
        ? `已经写了第 1–${written} 章：AI 照正文归纳类型、卖点、主角、金手指与跨章的全局要求，不另编正文里没有的设定。${keep}`
        : keep || '写下你的脑洞，AI 把它展开成一份小说配置：类型、卖点、主角、金手指、跨章的全局要求。',
    fields: [
      {
        kind: 'textarea',
        key: 'idea',
        label: written > 0 ? '补充要求（可留空）' : '一句话 / 脑洞',
        value: defaults?.idea ?? '',
        rows: 5,
        required: written === 0,
        placeholder:
          written > 0
            ? '比如：卖点多写主角的反差；后面打算转向校园之外的大世界。'
            : '比如：一个从火里活下来的人回到起火的地方，发现幸存者不止他一个。',
      },
      {
        kind: 'number',
        key: 'totalChapters',
        label: '总章数',
        // 已经写了正文时与「从已写正文补齐」问总章数的缺省同一个算法（model/importText.ts 的 defaultTotalChapters）。
        value: defaults?.totalChapters ?? Math.max(DEFAULT_TOTAL, Math.ceil((written * 2) / 50) * 50),
        min: Math.max(1, written),
        max: 5000,
      },
      {
        kind: 'number',
        key: 'wordsPerChapter',
        label: '每章字数',
        value: defaults?.wordsPerChapter ?? DEFAULT_WORDS,
        min: 200,
        max: 30000,
        step: 100,
      },
    ],
    note: (v) => ({
      // 原因（写 1 次、转写 1 次……）太长，这一行只报数；主按钮的提示里有全句。
      text: `全书约 ${totalWords(Number(v.totalChapters) * Number(v.wordsPerChapter))} · ${describeCalls(CONFIG_CALLS).replace(/（.*）$/, '')} · Ctrl+Enter 提交`,
    }),
    submitLabel: '生成小说配置',
    onSubmit: (v) => {
      if (store.busy) {
        return;
      }
      showTab('chat');
      vscode.postMessage({ type: 'switchTab', tab: 'chat' });
      setBusy(true);
      vscode.postMessage({
        type: 'send',
        payload: {
          text: String(v.idea),
          stage: 'setting',
          capability: 'generate',
          target: { kind: 'setting', doc: 'config' },
          targetNo: 1,
          setup: { totalChapters: Number(v.totalChapters), wordsPerChapter: Number(v.wordsPerChapter) },
          attachments: [],
          excludedIds: [],
        },
      });
    },
  });
}
