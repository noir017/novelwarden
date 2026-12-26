/**
 * 构建期探测可选扩展目录（`extensions/*`），生成 gitignored 的前后端注册文件：
 * - `src/core/addons/generated.ts`：注册检测到的后端 `CoreAddon`
 * - `media/src/addons/generated.ts`：注册检测到的前端 `MediaAddon`
 *
 * 兼容单文件构建（`esbuild.js` 的 VS Code CJS bundle、`bun build --compile` 的独立版/sidecar、
 * `build-android-server.js` 的 node 单文件）：所有扩展在构建期静态装配，目录被删掉时生成空注册表 `[]`，
 * 主工程与前端零引用 `extensions/*`。
 *
 * 内容未变时不写盘，写入走临时文件 + rename，支持多进程测试并发调用。
 *
 * 用法：node scripts/detect-addons.js
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const EXTENSIONS_DIR = path.join(ROOT, 'extensions');
const CORE_OUT = path.join(ROOT, 'src', 'core', 'addons', 'generated.ts');
const MEDIA_OUT = path.join(ROOT, 'media', 'src', 'addons', 'generated.ts');

/** 已知可选扩展清单：按目录探测存在性，不硬编码进主工程源码。 */
const KNOWN_ADDONS = [
  {
    id: 'acp',
    dir: path.join(EXTENSIONS_DIR, 'acp'),
    coreEntry: path.join(EXTENSIONS_DIR, 'acp', 'addon.ts'),
    coreImport: '../../../extensions/acp/addon',
    coreExport: 'acpCoreAddon',
    mediaEntry: path.join(EXTENSIONS_DIR, 'acp', 'media', 'addon.ts'),
    mediaImport: '../../../extensions/acp/media/addon',
    mediaExport: 'acpMediaAddon',
    cssEntry: path.join(EXTENSIONS_DIR, 'acp', 'media', 'agent.css'),
    cssName: 'acp',
    staleMediaFiles: ['acp.css', 'acp.js'],
  },
];

/** 写一份生成文件：内容没变不碰，变了就写临时文件再改名。别的进程（并行跑着的测试）读到的总是完整的一份。 */
function writeIfChanged(outPath, content) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  let current;
  try {
    current = fs.readFileSync(outPath, 'utf8');
  } catch {
    current = undefined;
  }
  if (current === content) {
    return false;
  }
  const tmp = `${outPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, outPath);
  return true;
}

function renderCore(found) {
  const lines = [
    '// 由 scripts/detect-addons.js 自动生成，勿手改。',
    "import type { CoreAddon } from './types';",
  ];
  for (const a of found) {
    lines.push(`import { ${a.coreExport} } from '${a.coreImport}';`);
  }
  lines.push('');
  const list = found.map((a) => a.coreExport).join(', ');
  lines.push(`export const CORE_ADDONS: readonly CoreAddon[] = [${list}];`);
  lines.push('');
  return lines.join('\n');
}

function renderMedia(found) {
  const lines = [
    '// 由 scripts/detect-addons.js 自动生成，勿手改。',
    "import type { MediaAddon } from './types';",
  ];
  for (const a of found) {
    lines.push(`import { ${a.mediaExport} } from '${a.mediaImport}';`);
  }
  lines.push('');
  const list = found.map((a) => a.mediaExport).join(', ');
  lines.push(`export const MEDIA_ADDONS: readonly MediaAddon[] = [${list}];`);
  lines.push('');
  return lines.join('\n');
}

/**
 * 探测扩展并生成注册表。
 * @param {{ quiet?: boolean }} [opts]
 */
function detectAddons(opts = {}) {
  const { quiet = false } = opts;
  const coreFound = [];
  const mediaFound = [];
  const cssEntries = {};
  const staleMediaFiles = [];

  for (const addon of KNOWN_ADDONS) {
    const hasCore = fs.existsSync(addon.coreEntry);
    const hasMedia = fs.existsSync(addon.mediaEntry);
    const hasCss = fs.existsSync(addon.cssEntry);
    if (hasCore) coreFound.push(addon);
    if (hasMedia) mediaFound.push(addon);
    if (hasCss) {
      cssEntries[addon.cssName] = addon.cssEntry;
    } else {
      staleMediaFiles.push(...addon.staleMediaFiles);
    }
  }

  const changedCore = writeIfChanged(CORE_OUT, renderCore(coreFound));
  const changedMedia = writeIfChanged(MEDIA_OUT, renderMedia(mediaFound));

  if (!quiet && (changedCore || changedMedia)) {
    const names = coreFound.map((a) => a.id);
    console.log(`✓ 探测扩展注册表（${names.length > 0 ? names.join(', ') : '无可选扩展'}）`);
  }

  return {
    addons: coreFound.map((a) => a.id),
    cssEntries,
    staleMediaFiles,
  };
}

module.exports = { detectAddons, writeIfChanged, CORE_OUT, MEDIA_OUT, EXTENSIONS_DIR };

if (require.main === module) {
  try {
    detectAddons();
  } catch (e) {
    console.error(e.message ?? e);
    process.exit(1);
  }
}
