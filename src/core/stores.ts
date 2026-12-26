import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConfigStore, PersistedSettings } from './config';
import { writeFileAtomic } from './model/fs';

/**
 * 文件后端的配置与密钥存储，双壳共用（独立版直接用；VS Code 壳在
 * 迁移完成后切过来）。落点统一在配置目录（默认 ~/.novelwarden/）。
 *
 * 两份都整份覆盖：写临时文件再改名（`writeFileAtomic`），同一份文件的写入排队。磁盘上那份读不懂时，盖掉之前先另存一份
 * （{@link keepBroken}）——里面多半还认得出作者的 Key，不能当成空的直接冲掉。
 */

/**
 * 配置目录 —— 配置与密钥的用户主目录存储。
 *
 * 解析顺序：`NOVELWARDEN_HOME` > `NOVELFORGE_HOME` > 已存在的 ~/.novelwarden >
 * 已存在的 ~/.novelforge > ~/.novelwarden。改名不能丢旧配置与密钥：旧目录还在、
 * 新目录还没建时继续用旧的（作者确认迁移之前不碰它）。
 *
 * 环境变量可以把它挪到别处：Android 壳把家目录设成放书的公共目录
 * （新建一本书、打开文件夹都从家目录起），密钥却不能跟着落到别的 app 也读得到的地方，就指回 app 私有目录。
 */
export function homeDir(): string {
  const explicit = process.env.NOVELWARDEN_HOME?.trim() || process.env.NOVELFORGE_HOME?.trim();
  if (explicit) {
    return explicit;
  }
  const fresh = path.join(os.homedir(), '.novelwarden');
  if (fsSync.existsSync(fresh)) {
    return fresh;
  }
  const legacy = path.join(os.homedir(), '.novelforge');
  if (fsSync.existsSync(legacy)) {
    return legacy;
  }
  return fresh;
}

/** 每份文件一条写入队：两次「读、改、写」交错会丢掉其中一次的改动。 */
const writeQueues = new Map<string, Promise<unknown>>();

function queued<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const run = (writeQueues.get(file) ?? Promise.resolve()).then(fn);
  writeQueues.set(
    file,
    run.catch(() => undefined)
  );
  return run;
}

/**
 * 写之前读一遍磁盘上的那份。没有是空对象；读得到却不是一个 JSON 对象时先另存成 `<原名>.broken-<时间>`，再当空的。
 * 别的读取错误（权限）照样抛：拿空对象盖过去就是把 Key 全丢了。
 */
async function readJsonObject(file: string): Promise<Record<string, string>> {
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return {};
    }
    throw err;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
  } catch {
    // 落到下面另存。
  }
  await keepBroken(file, raw);
  return {};
}

/** 读不懂的那份另存在旁边（空文件不留）。权限只给自己：里面可能有 Key。 */
async function keepBroken(file: string, raw: string): Promise<void> {
  if (raw.trim()) {
    await writeFileAtomic(`${file}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}`, raw, { mode: 0o600 });
  }
}

export class FileConfigStore implements ConfigStore {
  readonly filePath = path.join(homeDir(), 'config.json');

  /** 上一次读到的（这个进程里）。 */
  private last: PersistedSettings | undefined;

  read(): PersistedSettings | undefined {
    // read() 是同步接口（readConfig 到处同步调用）；文件极小，同步读可接受。
    try {
      this.last = JSON.parse(fsSync.readFileSync(this.filePath, 'utf8')) as PersistedSettings;
    } catch (err) {
      // 文件不在就是没有设置。读不到、读不懂（Windows 上正被改名盖过去的那一瞬、手改到一半）用上一次读到的：
      // 当成没有的话，这一刻发起的生成会用上缺省模型与缺省设置。
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        this.last = undefined;
      }
    }
    return this.last;
  }

  async write(settings: PersistedSettings): Promise<void> {
    await queued(this.filePath, async () => {
      await fs.mkdir(homeDir(), { recursive: true });
      await readJsonObject(this.filePath);
      // 里面有服务地址、托管 agent 的环境变量。以前建的是 0644，覆盖写会沿用原来的权限位，所以先收紧。
      await fs.chmod(this.filePath, 0o600).catch(() => undefined);
      await writeFileAtomic(this.filePath, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
    });
  }
}

export interface SecretStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/**
 * 配置目录下的 secrets.json（旧装可能是 ~/.novelforge/secrets.json）。JSON 无法写文件头注释，首次创建时
 * 同目录放一个 README.txt 说明「不要提交 secrets.json」。
 * Windows 无 POSIX 权限位，仅依赖用户主目录隔离。
 */
export class FileSecretStore implements SecretStore {
  private readonly filePath = path.join(homeDir(), 'secrets.json');

  private async load(): Promise<Record<string, string>> {
    try {
      return JSON.parse(await fs.readFile(this.filePath, 'utf8'));
    } catch {
      return {};
    }
  }

  private async save(data: Record<string, string>): Promise<void> {
    await fs.mkdir(homeDir(), { recursive: true });
    await writeFileAtomic(this.filePath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    const readme = path.join(homeDir(), 'README.txt');
    try {
      await fs.stat(readme);
    } catch {
      await fs.writeFile(readme, 'secrets.json 存放各服务商的 API Key，请勿提交到版本库。\n', 'utf8');
    }
  }

  async get(key: string): Promise<string | undefined> {
    return (await this.load())[key];
  }

  async set(key: string, value: string): Promise<void> {
    await queued(this.filePath, async () => {
      await this.save({ ...(await readJsonObject(this.filePath)), [key]: value });
    });
  }

  async delete(key: string): Promise<void> {
    await queued(this.filePath, async () => {
      const data = await readJsonObject(this.filePath);
      if (!(key in data)) {
        return;
      }
      delete data[key];
      await this.save(data);
    });
  }
}
