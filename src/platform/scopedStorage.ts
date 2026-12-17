import type { StateStorage } from "zustand/middleware";
import { captureAccountScopeToken, type AccountScopeToken } from "./accountScope";

function scopedKey(name: string): string {
  const scope = captureAccountScopeToken();
  // Fail closed before Host scope initialization: no user payload is readable.
  if (!scope) return `scope:unavailable:${name}`;
  // Existing store unit tests run without a Host. Keep their synthetic default storage
  // unscoped, while explicit test tokens still exercise the production isolation path.
  if (
    import.meta.env.MODE === "test" &&
    scope.authTenantId === "test" &&
    scope.principalKey === "test" &&
    scope.generation === 0
  ) {
    return name;
  }
  return `scope:${scope.authTenantId}:${scope.principalKey}:${name}`;
}

const UNAVAILABLE_PREFIX = "scope:unavailable:";

export const scopedLocalStorage = {
  getItem: (name) => globalThis.localStorage?.getItem(scopedKey(name)) ?? null,
  setItem: (name, value) => globalThis.localStorage?.setItem(scopedKey(name), value),
  removeItem: (name) => globalThis.localStorage?.removeItem(scopedKey(name)),
} satisfies StateStorage;

export interface ScopedPersistStorage extends StateStorage {
  /** 当前账号那份数据是否已读进内存（读过才允许写）。 */
  isHydrated: (name: string) => boolean;
  /** 内存被重置为初始值：在下一次 rehydrate 之前禁止写回，免得把初始值落盘。 */
  forgetHydration: () => void;
}

/**
 * 给 zustand persist 用的账号作用域存储：只有读过当前账号那份数据之后才允许写。
 *
 * persist 每次 `set` 都把整份状态写回。作用域令牌刚装上、`rehydrate` 还没跑完的空档里，
 * 内存还是初始值（或上一个作用域的值），这时任何一次 `set`（例如模型列表加载完成）
 * 都会把它写进当前账号的键，覆盖掉用户存着的设置。
 */
export function createScopedPersistStorage(): ScopedPersistStorage {
  const hydratedKeys = new Map<string, string>();
  const writable = (name: string): string | null => {
    const key = scopedKey(name);
    return hydratedKeys.get(name) === key ? key : null;
  };
  return {
    getItem: (name) => {
      const key = scopedKey(name);
      if (key.startsWith(UNAVAILABLE_PREFIX)) hydratedKeys.delete(name);
      else hydratedKeys.set(name, key);
      return globalThis.localStorage?.getItem(key) ?? null;
    },
    setItem: (name, value) => {
      const key = writable(name);
      if (key) globalThis.localStorage?.setItem(key, value);
    },
    removeItem: (name) => {
      const key = writable(name);
      if (key) globalThis.localStorage?.removeItem(key);
    },
    isHydrated: (name) => writable(name) !== null,
    forgetHydration: () => hydratedKeys.clear(),
  };
}

export const scopedPersistStorage = createScopedPersistStorage();

/**
 * 同一账号的这份数据被别的窗口改写了（多窗口共用 localStorage，各自内存互不相通）。
 * 调用方应据此 rehydrate，否则下一次 `set` 会用本窗口的旧值把对方的修改覆盖回去。
 */
export function onScopedStorageChange(name: string, handler: () => void): () => void {
  const target = globalThis.window;
  if (!target?.addEventListener) return () => {};
  const listener = (event: StorageEvent) => {
    if (event.key === scopedKey(name)) handler();
  };
  target.addEventListener("storage", listener);
  return () => target.removeEventListener("storage", listener);
}

/**
 * 删除且仅删除指定账号的前端持久状态。调用方应传入操作开始时捕获的 token，
 * 避免异步 Reset 返回期间账号发生切换而误删新账号数据。
 */
export function clearCurrentAccountScopedStorage(scopeToken?: AccountScopeToken): number {
  const scope = scopeToken ?? captureAccountScopeToken();
  const storage = globalThis.localStorage;
  if (!scope || !storage) return 0;
  const prefix = `scope:${scope.authTenantId}:${scope.principalKey}:`;
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  for (const key of keys) storage.removeItem(key);
  return keys.length;
}
