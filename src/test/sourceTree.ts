/**
 * 静态源码扫描测试共用：异步并行读取一棵源码树，同一测试文件内只读一遍。
 *
 * 不用 `readdirSync` + `readFileSync` 逐个同步打开：Windows 上刚检出 / 刚改过的文件首次打开要等
 * Defender 实时扫描，同步串行打开 `src` 下 2000+ 个文件实测 6～8 秒，超过 vitest 默认 5 秒的用例
 * 超时；全量并发跑时多个 worker 同时冷读，更容易撞上。异步读取交给 libuv 线程池并行打开，
 * 同样的冷文件实测约 1.5 秒；读过一次后文件是热的，再读约 0.1 秒。
 */
import { readdir, readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";

export type SourceTreeFile = {
  /** 绝对路径。 */
  path: string;
  /** 相对扫描根目录、统一用 `/` 分隔的路径。 */
  relPath: string;
  text: string;
};

/** 按文件名决定是否读取（目录总是递归进入）。 */
export type SourceFileFilter = (fileName: string) => boolean;

async function listFiles(directory: string, accept: SourceFileFilter): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) return listFiles(path, accept);
      return entry.isFile() && accept(entry.name) ? [path] : [];
    }),
  );
  return nested.flat();
}

/** 读取 `root` 下所有被 `accept` 选中的文件；顺序与目录遍历顺序一致。 */
export async function readSourceTree(
  root: string,
  accept: SourceFileFilter,
): Promise<SourceTreeFile[]> {
  const files = await listFiles(root, accept);
  return Promise.all(
    files.map(async (path) => ({
      path,
      relPath: relative(root, path).replaceAll("\\", "/"),
      text: await readFile(path, "utf8"),
    })),
  );
}

/** 返回带缓存的读取函数：同一测试文件里多个用例共用一次扫描结果。 */
export function sourceTreeReader(
  root: string,
  accept: SourceFileFilter,
): () => Promise<SourceTreeFile[]> {
  let pending: Promise<SourceTreeFile[]> | undefined;
  return () => (pending ??= readSourceTree(root, accept));
}
