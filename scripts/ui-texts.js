/**
 * 扫出源码里写死的中文文案，供操作记录过滤（`src/core/runtime/usageLog.ts` 的 `usageTextFilter`）：按钮上的字在这张表里
 * 才记，书名、章名、人名不在源码里，自然记不进去。带插值的模板写成 `第 \0 章`（`\0` 是填进去的那一段）。
 *
 * 只按引号找、不解析语法：多扫进来几句注释里的字也无妨——反正是公开源码里的字。
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DIRS = ['media/src', 'src', 'extensions'];
const SKIP = /(?:^|[\\/])(?:node_modules|mediaAssets\.ts|generated\.ts|[^\\/]*Prompt\.ts)$/;
const MAX = 60;
const HAN = /\p{Script=Han}/gu;

function* sources(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (SKIP.test(p)) continue;
    if (e.isDirectory()) yield* sources(p);
    else if (p.endsWith('.ts')) yield p;
  }
}

/** 一份源码里的文案。 */
function textsIn(source) {
  const out = [];
  const add = (raw) => {
    const text = raw.trim();
    const han = text.replaceAll('\0', '').match(HAN)?.length ?? 0;
    // 模板里固定的字太少（「《${title}》」、`第${x}`）什么都对得上，等于没过滤。
    if (text.length <= MAX && han >= (text.includes('\0') ? 2 : 1)) out.push(text);
  };
  for (const m of source.matchAll(/'([^'\\\n]+)'|"([^"\\\n]+)"/g)) add(m[1] ?? m[2]);
  for (const m of source.matchAll(/`([^`\\\n]+)`/g)) add(m[1].replace(/\$\{[^{}]*\}/g, '\0'));
  // 页面模板里标签之间的字（`<span>自动同步</span>`）。
  for (const m of source.matchAll(/>([^<>`'"$\n]+)</g)) add(m[1]);
  return out;
}

function collectUiTexts() {
  const all = new Set();
  for (const dir of DIRS) {
    const abs = path.join(ROOT, dir);
    if (!fs.existsSync(abs)) continue;
    for (const file of sources(abs)) {
      for (const t of textsIn(fs.readFileSync(file, 'utf8'))) all.add(t);
    }
  }
  return [...all].filter((t) => !t.includes('${')).sort();
}

module.exports = { collectUiTexts, textsIn };
