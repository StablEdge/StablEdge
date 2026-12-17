/**
 * 跨对话待审改动的查找缓存：编辑器打开的文件不在当前对话的改动里时，问宿主它挂在本项目
 * 哪个对话（或子代理作用域）名下。编辑器正文与工具条「保留全部」共用同一份结果。
 *
 * 真相在宿主（`edit_changes_find_by_path`），每次查找宿主都要读改动缓存，所以这里：
 * - 同一 key 并发的查找合并成一次；
 * - 查完 `PENDING_LOOKUP_TTL_MS` 内同一 key 再查直接用缓存，期内被触发过的到期补查一次；
 * - 结果与上次相同时不写 store（订阅者不重渲染）；
 * - 保留 / 撤销等明确改变归属的操作后，`invalidatePendingEditOwners` 让相关 key 失效并立即重查。
 */
import { create } from "zustand";
import type { EditChangeOwner } from "../../../generated/commands";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { PENDING_LOOKUP_TTL_MS } from "./constants";

/** 查找结果：`owners` 按最近写入从新到旧；查不到或查询失败为空数组。 */
export interface PendingEditLookup {
  workspaceUuid: string | null;
  owners: EditChangeOwner[];
}

interface PendingEditOwnersState {
  byKey: Record<string, PendingEditLookup>;
  lookup: (workspaceUuid: string | null, path: string) => Promise<void>;
}

interface LookupRequest {
  workspaceUuid: string | null;
  path: string;
}

const inflight = new Map<string, Promise<void>>();
/** 每个 key 最近一次查完的时间（`Date.now()`）。 */
const fetchedAt = new Map<string, number>();
/** 有效期内被触发过的 key → 到期补查的定时器。 */
const trailing = new Map<string, ReturnType<typeof setTimeout>>();
/** 在途期间被判失效的 key：这一轮回来后再查一次。 */
const rerun = new Set<string>();
/** 每个 key 最近一次的查询参数（补查与失效重查用）。 */
const requests = new Map<string, LookupRequest>();
/** 重置代次：重置前发出、重置后才回来的结果直接丢弃。 */
let epoch = 0;

/** 与 `samePath` 同一口径的路径写法（分隔符 / 末尾分隔符 / 盘符大小写不敏感）。 */
export function normalizedPendingPath(path: string): string {
  return path
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .replace(/^([a-z]):/i, (_, drive: string) => `${drive.toLowerCase()}:`);
}

/** 缓存键：项目 + 规范化路径。 */
export function pendingEditKey(workspaceUuid: string | null, path: string): string {
  return `${workspaceUuid ?? ""}|${normalizedPendingPath(path)}`;
}

function sameOwners(a: readonly EditChangeOwner[], b: readonly EditChangeOwner[]): boolean {
  return a.length === b.length && JSON.stringify(a) === JSON.stringify(b);
}

function clearTrailing(key: string): void {
  const timer = trailing.get(key);
  if (timer === undefined) return;
  clearTimeout(timer);
  trailing.delete(key);
}

function applyResult(key: string, request: LookupRequest, owners: EditChangeOwner[]): void {
  fetchedAt.set(key, Date.now());
  const list = Array.isArray(owners) ? owners : [];
  const previous = usePendingEditOwnersStore.getState().byKey[key];
  if (previous && sameOwners(previous.owners, list)) return;
  usePendingEditOwnersStore.setState((state) => ({
    byKey: { ...state.byKey, [key]: { workspaceUuid: request.workspaceUuid, owners: list } },
  }));
}

/** 真正问一次宿主（不看有效期）。 */
function fetchOwners(key: string, request: LookupRequest): Promise<void> {
  clearTrailing(key);
  const startedEpoch = epoch;
  const task: Promise<void> = invokeCmd(CMD.EDIT_CHANGES_FIND_BY_PATH, {
    workspaceUuid: request.workspaceUuid,
    path: request.path,
  })
    .catch((): EditChangeOwner[] => [])
    .then((owners) => {
      if (startedEpoch === epoch) applyResult(key, request, owners);
    })
    .finally(() => {
      if (inflight.get(key) === task) inflight.delete(key);
      if (rerun.delete(key) && startedEpoch === epoch) {
        void fetchOwners(key, requests.get(key) ?? request);
      }
    });
  inflight.set(key, task);
  return task;
}

/** 有效期内被触发：到期补查一次（已排上的不重复排）。 */
function scheduleTrailing(key: string, lastFetchedAt: number): void {
  if (trailing.has(key)) return;
  const wait = Math.max(0, lastFetchedAt + PENDING_LOOKUP_TTL_MS - Date.now());
  const timer = setTimeout(() => {
    trailing.delete(key);
    const request = requests.get(key);
    if (request && !inflight.has(key)) void fetchOwners(key, request);
  }, wait);
  trailing.set(key, timer);
}

export const usePendingEditOwnersStore = create<PendingEditOwnersState>()(() => ({
  byKey: {},
  lookup: (workspaceUuid, path) => {
    const key = pendingEditKey(workspaceUuid, path);
    const request: LookupRequest = { workspaceUuid, path };
    requests.set(key, request);
    const running = inflight.get(key);
    if (running) return running;
    const last = fetchedAt.get(key);
    if (last !== undefined && Date.now() - last < PENDING_LOOKUP_TTL_MS) {
      scheduleTrailing(key, last);
      return Promise.resolve();
    }
    return fetchOwners(key, request);
  },
}));

/**
 * 对话 `threadId` 的保留 / 撤销 / 部分保留之后调用（`paths` 省略 = 该对话全部）：缓存里归属含该对话、
 * 或还在途的相关 key 立即失效重查；与它无关的 key 不动。
 */
export function invalidatePendingEditOwners(
  threadId: string,
  paths?: readonly string[] | null,
): void {
  const wanted = paths ? new Set(paths.map(normalizedPendingPath)) : null;
  const { byKey } = usePendingEditOwnersStore.getState();
  for (const [key, request] of requests) {
    if (wanted && !wanted.has(normalizedPendingPath(request.path))) continue;
    const running = inflight.has(key);
    const owned = byKey[key]?.owners.some((owner) => owner.threadId === threadId) ?? false;
    if (!running && !owned) continue;
    fetchedAt.delete(key);
    if (running) rerun.add(key);
    else void fetchOwners(key, request);
  }
}

/** 测试用：清空缓存、在途查找与补查定时器。 */
export function resetPendingEditOwnersForTest(): void {
  epoch += 1;
  trailing.forEach((timer) => clearTimeout(timer));
  trailing.clear();
  inflight.clear();
  fetchedAt.clear();
  rerun.clear();
  requests.clear();
  usePendingEditOwnersStore.setState({ byKey: {} });
}
