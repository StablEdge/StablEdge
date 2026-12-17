/**
 * 兜底模型链：本地规整 + 与宿主同步。
 *
 * 链以宿主为准（存用户库，写入时宿主整表推给 sidecar，sidecar 重启时宿主再推回去），终端
 * `/settings models` 改的也是这一份。以前链只存在 modelStore 的前端持久化里：宿主还没存过时
 * `agent_fallback_models_get` 回 `null`，第一次加载把本地那份迁过去一次（`syncFallbackModels`），
 * 之后只采纳宿主的值。前端持久化字段再保留一个版本，只作迁移来源和离线显示。
 */
import { requireAccountScopeToken } from "../../../platform/accountScope";
import type { AccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { MAX_FALLBACK_CHAIN_LENGTH } from "./constants";

const AUTO_MODEL_KEY = "auto";

/** 去空、去 auto、去重并截断到上限；非数组返回空链（旧快照迁移也走这里）。 */
export function normalizeFallbackModels(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const key = item.trim();
    if (!key || key.toLowerCase() === AUTO_MODEL_KEY || seen.has(key)) continue;
    seen.add(key);
    if (seen.size >= MAX_FALLBACK_CHAIN_LENGTH) break;
  }
  return [...seen];
}

/** 把链移动一位；越界时原样返回。 */
export function moveFallbackModel(models: string[], index: number, delta: number): string[] {
  const target = index + delta;
  if (index < 0 || index >= models.length || target < 0 || target >= models.length) {
    return models;
  }
  const next = [...models];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/** 同步时要读写的那部分 store。 */
export interface FallbackStore {
  getState(): { fallbackModels: string[] };
  setState(partial: { fallbackModels: string[] }): void;
}

/**
 * 从宿主同步兜底链。宿主有值就采纳；宿主还没存过（`null`，从老版本升级上来）且有账号写权限时，
 * 把本地持久化的那份（空链也算）迁过去一次。宿主回的既不是链也不是 `null`（读失败等）就不动本地。
 */
export async function syncFallbackModels(
  store: FallbackStore,
  scopeToken: AccountScopeToken | null,
): Promise<void> {
  const hosted: unknown = await invokeCmd(CMD.AGENT_FALLBACK_MODELS_GET);
  if (Array.isArray(hosted)) {
    store.setState({ fallbackModels: normalizeFallbackModels(hosted) });
    return;
  }
  if (hosted !== null || !scopeToken) return;
  const migrated = await invokeCmd(CMD.AGENT_FALLBACK_MODELS_SET, {
    models: normalizeFallbackModels(store.getState().fallbackModels),
    scopeToken,
  });
  store.setState({ fallbackModels: normalizeFallbackModels(migrated) });
}

/** 整表替换宿主的兜底链（宿主推给 sidecar），回宿主收下的链；没有账号写权限时抛错。 */
export async function saveFallbackModels(models: string[]): Promise<string[]> {
  const saved = await invokeCmd(CMD.AGENT_FALLBACK_MODELS_SET, {
    models,
    scopeToken: requireAccountScopeToken(),
  });
  return normalizeFallbackModels(saved);
}

/** 替换兜底链：先就地改 store，再写宿主并采纳宿主收下的链；写失败时回滚本地并抛出。 */
export async function replaceFallbackModels(store: FallbackStore, models: string[]): Promise<void> {
  const previous = store.getState().fallbackModels;
  const next = normalizeFallbackModels(models);
  store.setState({ fallbackModels: next });
  try {
    store.setState({ fallbackModels: await saveFallbackModels(next) });
  } catch (error) {
    store.setState({ fallbackModels: previous });
    throw error;
  }
}
