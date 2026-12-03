const esbuild = require('esbuild');
const { buildMedia } = require('./scripts/build-media');
const { detectAddons } = require('./scripts/detect-addons');
const { embedSkills } = require('./scripts/embed-skills');

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

/** @type {import('esbuild').Plugin} */
const problemMatcherPlugin = {
  name: 'problem-matcher',
  setup(build) {
    build.onStart(() => console.log('[watch] build started'));
    build.onEnd((result) => {
      result.errors.forEach(({ text, location }) => {
        console.error(`✘ [ERROR] ${text}`);
        if (location) {
          console.error(`    ${location.file}:${location.line}:${location.column}:`);
        }
      });
      console.log('[watch] build finished');
    });
  },
};

async function main() {
  // 前端资源（media/src → dist/media/）与扩展主体一起构建：
  // F5 调试前只跑 `npm run compile`，漏了这一步 webview 会 404。
  detectAddons({ quiet: true });
  await buildMedia({ watch });
  // 内置写作技能是仓库里的目录，bundle 之前先内嵌成 core 能 import 的生成文件（见那个脚本）。
  embedSkills();

  const ctx = await esbuild.context({
    entryPoints: ['src/shells/vscode/extension.ts'],
    bundle: true,
    format: 'cjs',
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: 'node',
    target: 'node18',
    outfile: 'dist/extension.js',
    external: ['vscode'],
    logLevel: 'silent',
    plugins: [problemMatcherPlugin],
  });

  if (watch) {
    await ctx.watch();
  } else {
    await ctx.rebuild();
    await ctx.dispose();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
