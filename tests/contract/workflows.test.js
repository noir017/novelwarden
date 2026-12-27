/**
 * 发布与构建工作流安全边界不变式（todo 29B）：
 * - 顶层默认零权限（permissions: {}），各 job 按最小权限声明，仅 release.yml 的 release job 拥有 contents: write
 * - 所有外部 GitHub Action 固定到 40 位 commit SHA，禁用 latest / stable 等浮动工具版本
 * - 适用依赖锁文件（package-lock.json、src/shells/desktop/Cargo.lock）落盘跟踪
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { ROOT } = require('../helpers/load');

const WORKFLOWS_DIR = path.join(ROOT, '.github', 'workflows');
const workflowFiles = fs.readdirSync(WORKFLOWS_DIR).filter(f => f.endsWith('.yml')).sort();

/** 极简按缩进解析 jobs 与各 job 下的 permissions 块（不引入外部 YAML 依赖）。 */
function parseJobs(text) {
  const lines = text.split(/\r?\n/);
  const jobs = new Map();
  let inJobs = false;
  let currentJob = null;
  let inJobPerms = false;

  for (const raw of lines) {
    const line = raw.replace(/#.*$/, '');
    if (!line.trim()) continue;
    if (/^jobs:\s*$/.test(line)) {
      inJobs = true;
      currentJob = null;
      inJobPerms = false;
      continue;
    }
    if (inJobs && /^\S/.test(line)) {
      inJobs = false;
      currentJob = null;
      inJobPerms = false;
      continue;
    }
    if (!inJobs) continue;

    const jobMatch = /^  ([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (jobMatch) {
      currentJob = jobMatch[1];
      jobs.set(currentJob, { hasPermissions: false, permissions: {} });
      inJobPerms = false;
      continue;
    }
    if (!currentJob) continue;

    if (/^    permissions:\s*$/.test(line)) {
      jobs.get(currentJob).hasPermissions = true;
      inJobPerms = true;
      continue;
    }
    if (inJobPerms) {
      const permMatch = /^      ([a-z-]+):\s*(\S+)\s*$/.exec(line);
      if (permMatch) {
        jobs.get(currentJob).permissions[permMatch[1]] = permMatch[2];
        continue;
      }
      if (/^    \S/.test(line)) inJobPerms = false;
    }
  }
  return jobs;
}

describe('工作流权限、版本固定与依赖锁文件', () => {
  test('所有工作流顶层均为 permissions: {} 且每个 job 显式声明最小权限', () => {
    assert.ok(workflowFiles.length >= 4, '缺少工作流文件');
    for (const file of workflowFiles) {
      const text = fs.readFileSync(path.join(WORKFLOWS_DIR, file), 'utf8');
      assert.match(text, /^permissions:\s*\{\}\s*$/m, `${file} 顶层必须声明 permissions: {}`);

      const jobs = parseJobs(text);
      assert.ok(jobs.size > 0, `${file} 未解析到 jobs`);
      for (const [jobName, info] of jobs) {
        assert.ok(info.hasPermissions, `${file} 的 job "${jobName}" 缺少显式 permissions`);
        if (info.permissions.contents === 'write') {
          assert.equal(file, 'release.yml', `${file} 的 job "${jobName}" 不应持有 contents: write`);
          assert.equal(jobName, 'release', `release.yml 仅 release job 可持有 contents: write，发现 "${jobName}"`);
        }
      }
    }
  });

  test('所有外部 Action 固定到 40 位 commit SHA，且禁用浮动工具版本', () => {
    for (const file of workflowFiles) {
      const text = fs.readFileSync(path.join(WORKFLOWS_DIR, file), 'utf8');
      const usesLines = text.match(/^\s*-?\s*uses:\s*([^\s#]+)/gm) || [];
      assert.ok(usesLines.length > 0, `${file} 未找到 uses`);
      for (const line of usesLines) {
        const ref = line.replace(/^\s*-?\s*uses:\s*/, '').trim();
        if (ref.startsWith('./')) continue;
        assert.match(ref, /^[^@]+@[0-9a-f]{40}$/, `${file} 中外部 Action 未固定到 40 位 SHA：${ref}`);
      }
      assert.doesNotMatch(text, /bun-version:\s*['"]?latest['"]?/, `${file} 仍使用 bun-version: latest`);
      assert.doesNotMatch(text, /@vscode\/vsce@latest/, `${file} 仍使用 @vscode/vsce@latest`);
      assert.doesNotMatch(text, /dtolnay\/rust-toolchain@stable/, `${file} 仍使用 dtolnay/rust-toolchain@stable`);
    }
  });

  test('release.yml 保留完整构建、测试、打包校验与发布路径', () => {
    const text = fs.readFileSync(path.join(WORKFLOWS_DIR, 'release.yml'), 'utf8');
    const jobs = parseJobs(text);
    for (const required of ['version', 'test', 'bundles', 'desktop', 'docker', 'android', 'release']) {
      assert.ok(jobs.has(required), `release.yml 缺少 job "${required}"`);
    }
    assert.match(text, /校验 \.vsix 白名单清单/);
    assert.match(text, /node scripts\/verify-vsix\.js/);
    assert.match(text, /softprops\/action-gh-release@[0-9a-f]{40}/);
  });

  test('适用依赖锁文件均存在且非空', () => {
    for (const rel of ['package-lock.json', 'src/shells/desktop/Cargo.lock']) {
      const full = path.join(ROOT, rel);
      assert.ok(fs.existsSync(full), `缺少锁文件 ${rel}`);
      assert.ok(fs.statSync(full).size > 0, `锁文件为空 ${rel}`);
    }
  });
});
