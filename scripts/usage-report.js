/**
 * 分析操作记录（设置页「通用 → 操作记录」存下的 JSONL），按别扭程度列出来，出一份 Markdown。
 *
 * 用法：node scripts/usage-report.js [文件或目录…] [--days N]
 * 不给就读配置目录下的 `usage/`（`NOVELWARDEN_HOME`，缺省 `~/.novelwarden`）。
 *
 * 各项口径都是下面的常量；记录里只有事实（`src/core/protocol/usage.ts`），改口径不用重新收集。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** 连点：同一颗按钮 1 秒内接着点，连着 3 下以上。 */
const RAGE_GAP_MS = 1000;
const RAGE_COUNT = 3;
/** 弹层开了不到 4 秒、里面什么都没点就收了。 */
const BOUNCE_MS = 4000;
/** 来回切：A→B→A→B，每一下隔不到 15 秒。 */
const PINGPONG_GAP_MS = 15_000;
/** 反悔：做完 10 秒内撤销。 */
const REGRET_MS = 10_000;
/** 慢：点了半秒以上界面才动。 */
const SLOW_MS = 500;
/** 手指点的控件短边不到 32px 算小。 */
const SMALL_PX = 32;
/** 两件事之间隔了 1 分钟以上就不算同一件事的步骤。 */
const TASK_GAP_MS = 60_000;
/** 点完 3 秒内发出去的才算这一下引起的，之后的多半是页面自己发的。 */
const CAUSED_MS = 3000;
const NOTE_BEFORE_MS = 30_000;
const TOP = 12;

const UNDO = /^(?:undo|撤销)/;
const SWITCH = /^\[data-(?:tab|page|chat-seg|library-tab|project-tab|project-nav|settings-tab)=/;

/** 读不懂的行（写到一半断电）跳过。 */
function parse(text) {
  return text.split('\n').flatMap((line) => {
    try {
      const e = JSON.parse(line);
      return e && typeof e.t === 'number' && e.s && e.k ? [e] : [];
    } catch {
      return [];
    }
  });
}

/** 「导出（#usageExportBtn）」；没有字的只写控件名。 */
function title(e) {
  const where = e.in && !String(e.at).startsWith('#') ? `${e.in} › ${e.at}` : e.at;
  return e.label ? `${e.label}（${where}）` : String(where);
}

/** 按键计数，`add(key, 附带的数)`，`rows()` 从多到少。 */
function tally() {
  const map = new Map();
  return {
    add(key, value = 0) {
      const row = map.get(key) ?? { key, count: 0, values: [] };
      row.count++;
      row.values.push(value);
      map.set(key, row);
    },
    rows: () => [...map.values()].sort((a, b) => b.count - a.count),
  };
}

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;
const sum = (list) => list.reduce((a, b) => a + b, 0);

function analyze(events) {
  const sessions = new Map();
  for (const e of [...events].sort((a, b) => a.t - b.t)) {
    sessions.set(e.s, [...(sessions.get(e.s) ?? []), e]);
  }
  const t = Object.fromEntries(
    ['rage', 'dead', 'notControl', 'disabled', 'bounce', 'typedOnly', 'pingpong', 'regret', 'declined', 'slow', 'missed', 'small', 'longPress', 'errors', 'unknownKeys', 'tasks', 'used', 'keys'].map((k) => [k, tally()])
  );
  const notes = [];
  let activeMs = 0;

  for (const list of sessions.values()) {
    const clicks = list.filter((e) => e.k === 'click');
    for (let i = 1; i < list.length; i++) {
      if (list[i - 1].k !== 'hide') activeMs += Math.min(list[i].t - list[i - 1].t, TASK_GAP_MS);
    }

    for (let i = 0; i < clicks.length; ) {
      let j = i + 1;
      const same = (a, b) => a.at === b.at && a.in === b.in && a.n === b.n && b.t - a.t <= RAGE_GAP_MS;
      while (j < clicks.length && same(clicks[j - 1], clicks[j])) j++;
      if (j - i >= RAGE_COUNT) t.rage.add(title(clicks[i]), j - i);
      i = j;
    }

    for (const e of clicks) {
      if (e.ctl) t.used.add(title(e));
      if (e.dis) t.disabled.add(title(e));
      else if (e.r === -1) (e.ctl ? t.dead : t.notControl).add(title(e));
      else if (e.r >= SLOW_MS) t.slow.add(title(e), e.r);
      if (e.near && e.r === -1) t.missed.add(e.near);
      if (e.w && Math.min(e.w, e.h) < SMALL_PX) t.small.add(title(e), Math.min(e.w, e.h));
    }

    const switches = clicks.filter((e) => SWITCH.test(e.at));
    for (let i = 3; i < switches.length; i++) {
      const [a, b, c, d] = switches.slice(i - 3, i + 1);
      const quick = [b.t - a.t, c.t - b.t, d.t - c.t].every((ms) => ms <= PINGPONG_GAP_MS);
      if (quick && a.at === c.at && b.at === d.at && a.at !== b.at) {
        t.pingpong.add([title(a), title(b)].sort().join(' ⇄ '));
        i += 2;
      }
    }

    let steps = 0;
    let since;
    let last;
    let did;
    let acted = -Infinity;
    for (const e of list) {
      if (e.k === 'layer') {
        // 弹层自己多半没有字，说它是点了什么打开的。
        const opener = list.findLast((x) => (x.k === 'click' || x.k === 'key' || x.k === 'menu') && x.t <= e.t - e.ms);
        const name = title({ ...e, in: undefined }) + (opener ? `，从「${title(opener)}」打开` : '');
        if (!e.acts && e.typed) t.typedOnly.add(name, e.ms);
        else if (!e.acts && e.ms < BOUNCE_MS) t.bounce.add(name, e.ms);
      }
      if (e.k === 'ask' && !e.ok) t.declined.add(e.label ?? '（认不出的确认框）');
      if (e.k === 'err') t.errors.add(e.label ?? '（认不出的提示）');
      if (e.k === 'menu' && e.via === 'touch') t.longPress.add(title(e));
      if (e.k === 'key') (e.unknown ? t.unknownKeys : t.keys).add(e.at);
      if (e.k === 'note') notes.push({ ...e, before: list.filter((x) => x !== e && x.t <= e.t && e.t - x.t <= NOTE_BEFORE_MS) });

      const undo = (e.k === 'key' && UNDO.test(e.at)) || (e.k === 'click' && UNDO.test(e.label ?? '')) || (e.k === 'send' && UNDO.test(e.at));
      if (undo && did && e.t - did.t <= REGRET_MS) {
        t.regret.add(did.name, e.t - did.t);
        did = undefined;
      }

      // 一件事 = 上一次动作（或空了一分钟）之后，到发出这一次动作为止点了几下、花了多久。
      if (last && e.t - last.t > TASK_GAP_MS) {
        steps = 0;
        since = undefined;
      }
      if (e.k === 'click' || e.k === 'key') {
        steps++;
        acted = e.t;
        since ??= e.t;
      }
      if (e.k === 'send' && steps > 0 && e.t - acted <= CAUSED_MS) {
        const name = e.act ? `${e.at} › ${e.act}` : e.at;
        t.tasks.add(name, { steps, ms: e.t - since });
        if (!undo) did = { t: e.t, name };
        steps = 0;
        since = undefined;
      }
      last = e;
    }
  }

  const rows = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.rows()]));
  const starts = events.filter((e) => e.k === 'start');
  return {
    ...rows,
    notes: notes.sort((a, b) => a.t - b.t),
    events: events.length,
    sessions: sessions.size,
    days: new Set(events.map((e) => new Date(e.t).toDateString())).size,
    activeMin: Math.round(activeMs / 60_000),
    screens: [...new Set(starts.map((e) => e.screen))].filter(Boolean),
    versions: [...new Set(starts.map((e) => e.ver))].filter(Boolean),
  };
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)} 秒`;

/** 30 秒里的一步，写给人看。 */
function stepText(e) {
  const what = { click: '点', menu: '右键', key: '按', layer: '收起', send: '→', ask: '确认框', err: '报错', hide: '切走', show: '切回', start: '打开页面' }[e.k] ?? e.k;
  const tail = [e.dis && '置灰', e.r === -1 && '没反应', e.k === 'ask' && (e.ok ? '确定' : '取消')].filter(Boolean);
  return `${what} ${e.at || e.label ? title({ ...e, at: e.at ?? '' }) : ''}${tail.length ? `［${tail.join('，')}］` : ''}`.trim();
}

function render(a) {
  const out = [
    '# 操作记录分析',
    '',
    `${a.days} 天、${a.sessions} 次打开、约 ${a.activeMin} 分钟、${a.events} 条；版本 ${a.versions.join('、') || '不明'}；屏幕 ${a.screens.join('、') || '不明'}。`,
  ];
  const section = (name, hint, rows, extra) => {
    if (rows.length === 0) return;
    out.push('', `## ${name}`, '', ...(hint ? [hint, ''] : []));
    for (const r of rows.slice(0, TOP)) out.push(`- **${r.count} 次** ${r.key}${extra ? `：${extra(r)}` : ''}`);
    if (rows.length > TOP) out.push(`- 另有 ${rows.length - TOP} 项没列`);
  };

  if (a.notes.length > 0) {
    out.push('', '## 作者标的「这里不好用」');
    for (const n of a.notes) {
      out.push('', `### ${new Date(n.t).toLocaleString('zh-CN')}`, '', `> ${n.text?.replace(/\n/g, '\n> ') ?? ''}`, '');
      for (const e of n.before) out.push(`- −${Math.round((n.t - e.t) / 1000)} 秒 ${stepText(e)}`);
    }
  }
  section('连点', '同一处 1 秒内接着点：没反应，或看不出已经点上了。', a.rage, (r) => `最多连点 ${Math.max(...r.values)} 下`);
  section('点了没反应', '看着能点，1.5 秒内界面没有任何变化。', a.dead);
  section('点了置灰的', '想用却用不了：该说清为什么，或者不该置灰。', a.disabled);
  section('点了不能点的地方', '零星几次正常（随手点空白），集中在一处才说明它看着像能点。', a.notControl.filter((r) => r.count > 1));
  section('打开又马上关掉', `${BOUNCE_MS / 1000} 秒内关掉、里面什么都没点：找错地方了。`, a.bounce, (r) => `多半开了 ${seconds(median(r.values))}`);
  section('搜了没选', '打过字却什么都没选就关了：没搜到想要的。', a.typedOnly);
  section('来回切', '两页之间反复切：要一起看的东西拆在两处。', a.pingpong);
  section('做完就撤销', `${REGRET_MS / 1000} 秒内撤销：误操作，或结果和想的不一样。`, a.regret);
  section('确认框点了取消', '', a.declined);
  section('报错', '', a.errors);
  section('反应慢', `点了 ${SLOW_MS / 1000} 秒以上界面才动。`, a.slow, (r) => `多半 ${seconds(median(r.values))}`);
  section('手指点偏', '点空了，旁边 24px 内就是它。', a.missed);
  section('手指点的小按钮', `短边不到 ${SMALL_PX}px。`, a.small, (r) => `${Math.min(...r.values)}px`);
  section('长按', '想看是不是误触。', a.longPress);
  section('按了不存在的快捷键', '以为有、其实没有。', a.unknownKeys);

  const tasks = a.tasks.filter((r) => r.count > 1).sort((x, y) => sum(y.values.map((v) => v.steps)) - sum(x.values.map((v) => v.steps)));
  section('一件事要几步', '按总步数排。从上一件事之后的第一下点击算起，中间想事情的时间也在里面。', tasks, (r) => `一般 ${median(r.values.map((v) => v.steps))} 步、${seconds(median(r.values.map((v) => v.ms)))}`);
  section('最常点的', '', a.used);
  section('最常按的快捷键', '', a.keys);
  return `${out.join('\n')}\n`;
}

function filesOf(target) {
  if (!fs.statSync(target).isDirectory()) return [target];
  return fs.readdirSync(target).filter((n) => n.endsWith('.jsonl')).sort().map((n) => path.join(target, n));
}

function main(argv) {
  const at = argv.indexOf('--days');
  const days = at >= 0 ? Number(argv.splice(at, 2)[1]) : 0;
  const home = process.env.NOVELWARDEN_HOME?.trim() || path.join(os.homedir(), '.novelwarden');
  const targets = argv.length > 0 ? argv : [path.join(home, 'usage')];
  const missing = targets.find((t) => !fs.existsSync(t));
  if (missing) {
    console.error(`没有 ${missing}：先在「设置 → 通用 → 操作记录」里打开，用一阵再来。`);
    process.exit(1);
  }
  const from = days > 0 ? Date.now() - days * 86_400_000 : 0;
  const events = targets.flatMap(filesOf).flatMap((f) => parse(fs.readFileSync(f, 'utf8'))).filter((e) => e.t >= from);
  process.stdout.write(events.length > 0 ? render(analyze(events)) : '还没有记录。\n');
}

module.exports = { analyze, render, parse };

if (require.main === module) {
  main(process.argv.slice(2));
}
