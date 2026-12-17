/**
 * 发送前「目录是不是太旧」的判断（0.4.6-2 需求 5）。
 *
 * 模型目录只在启动、设置页、错误条「刷新模型」时拉取，应用开一整天时下架的模型还留在本地目录里，
 * 发出去才报错。这里补两种时机，都只在**用户手动发送**前由 `sendModelGate` 消费：
 * - 距上次成功拉取超过 `MODEL_CATALOG_STALE_MS`；
 * - 窗口重新获得焦点（离开过一阵），且距上次成功拉取至少 `MODEL_CATALOG_FOCUS_REFRESH_MIN_INTERVAL_MS`。
 *
 * 到期时发送闸门先刷新目录（最多等 `MODEL_CATALOG_PRESEND_REFRESH_TIMEOUT_MS`）再发，
 * 刷新时下架模型按回退顺序落位（`modelStorePrune.refreshModelMemory`）。消费一次后在最小间隔内
 * 不再到期，刷新失败也不会让每次发送都等一遍。
 */
import { useModelStore } from "./modelStore";

/** 目录多久没成功刷新就算旧（ms）。 */
export const MODEL_CATALOG_STALE_MS = 30 * 60 * 1000;
/** 窗口获得焦点触发「发前刷新」的最小间隔（ms），也是两次发前刷新之间的最小间隔。 */
export const MODEL_CATALOG_FOCUS_REFRESH_MIN_INTERVAL_MS = 60_000;
/** 发前刷新最多等多久（ms）；超时照常发，不让用户干等。 */
export const MODEL_CATALOG_PRESEND_REFRESH_TIMEOUT_MS = 3_000;

let lastLoadedAt = Number.NEGATIVE_INFINITY;
let lastConsumedAt = Number.NEGATIVE_INFINITY;
let focusPending = false;
let watching = false;

type ModelSnapshot = ReturnType<typeof useModelStore.getState>;

function isSettled(state: Pick<ModelSnapshot, "catalogStatus">): boolean {
  return state.catalogStatus === "ready" || state.catalogStatus === "empty";
}

/** 记一次成功拉取（测试也用它摆时间）。 */
export function noteCatalogLoaded(at: number = Date.now()): void {
  lastLoadedAt = at;
}

/** 窗口获得焦点（测试也用它模拟）。 */
export function noteWindowFocused(now: number = Date.now()): void {
  if (now - lastLoadedAt >= MODEL_CATALOG_FOCUS_REFRESH_MIN_INTERVAL_MS) focusPending = true;
}

/** 订阅目录加载结果与窗口焦点；重复调用无副作用。 */
export function watchModelCatalogFreshness(): void {
  if (watching) return;
  watching = true;
  if (isSettled(useModelStore.getState())) noteCatalogLoaded();
  useModelStore.subscribe((next, prev) => {
    if (prev.loading && !next.loading && isSettled(next)) noteCatalogLoaded();
  });
  if (typeof window !== "undefined") {
    window.addEventListener("focus", () => noteWindowFocused());
  }
}

/**
 * 这次发送前要不要先刷新目录；返回 true 时同时记为已消费（最小间隔内不再到期）。
 * 从没成功拉取过的目录交给发送闸门原有的「目录未就绪」逻辑，这里不管。
 */
export function consumeCatalogRefreshDue(now: number = Date.now()): boolean {
  watchModelCatalogFreshness();
  if (!Number.isFinite(lastLoadedAt)) return false;
  if (now - lastConsumedAt < MODEL_CATALOG_FOCUS_REFRESH_MIN_INTERVAL_MS) return false;
  const stale = now - lastLoadedAt >= MODEL_CATALOG_STALE_MS;
  const focused = focusPending && now - lastLoadedAt >= MODEL_CATALOG_FOCUS_REFRESH_MIN_INTERVAL_MS;
  if (!stale && !focused) return false;
  focusPending = false;
  lastConsumedAt = now;
  return true;
}

export function resetModelCatalogRefreshForTests(): void {
  lastLoadedAt = Number.NEGATIVE_INFINITY;
  lastConsumedAt = Number.NEGATIVE_INFINITY;
  focusPending = false;
}
