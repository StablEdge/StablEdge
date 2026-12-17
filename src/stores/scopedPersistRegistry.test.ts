import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { sourceTreeReader } from "../test/sourceTree";

/**
 * 用 `scopedPersistStorage` 的 persist store 在模块加载时账号作用域还没就绪：那一次读到的是
 * `scope:unavailable:*`，并且写入被挡住。只有登录后 `rehydrateUserPersistedStores` 重读过，
 * 这份数据才会读进来、之后的修改才会落盘；漏登记的 store 改动只留在内存里，重启或登出即丢
 * （2026-10-26 侧栏分组就是这样丢的；分组 0.4.7 起改存 user.db，store 只是宿主镜像，不再持久化）。
 */
const SOURCE_ROOT = resolve("src");
const REGISTRY_FILE = resolve(SOURCE_ROOT, "stores/resetUserStores.ts");
const SOURCE_FILE = /\.tsx?$/;
const TEST_FILE = /\.test\.tsx?$/;
const SCOPED_PERSIST = /createJSONStorage\(\s*\(\)\s*=>\s*scopedPersistStorage\s*\)/;
const STORE_EXPORT = /export const (use\w+Store)\s*=\s*create/g;

// 自己管读写时机、不靠 persist.rehydrate 的 store，写明理由再登记。
const EXEMPT_STORES: Readonly<Record<string, string>> = {};

const readSources = sourceTreeReader(
  SOURCE_ROOT,
  (name) => SOURCE_FILE.test(name) && !TEST_FILE.test(name),
);

async function scopedPersistStores(): Promise<{ path: string; store: string }[]> {
  return (await readSources()).flatMap(({ relPath, text }) => {
    if (!SCOPED_PERSIST.test(text)) return [];
    return [...text.matchAll(STORE_EXPORT)].map((match) => ({ path: relPath, store: match[1] }));
  });
}

describe("账号作用域 persist store 登记", () => {
  it("能找到用 scopedPersistStorage 的 store（防止正则失效后空转通过）", async () => {
    expect((await scopedPersistStores()).map((item) => item.store)).toContain("useTabFoldStore");
  });

  it("每个用 scopedPersistStorage 的 store 都在登录后重读、登出时清内存", async () => {
    const registry = readFileSync(REGISTRY_FILE, "utf8");
    const missing = (await scopedPersistStores())
      .filter(({ store }) => !(store in EXEMPT_STORES))
      .filter(
        ({ store }) =>
          !registry.includes(`${store}.persist.rehydrate()`) ||
          !new RegExp(`USER_STORES = \\[[^\\]]*\\b${store}\\b`).test(registry),
      );
    expect(missing).toEqual([]);
  });
});
