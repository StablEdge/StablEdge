/**
 * 增量写盘（THREAD_MESSAGES_PATCH）的基线：库内正文处于某个 revision 时，每段对应的段对象。
 *
 * 基线只存段对象的引用，不存 JSON：段对象本来就在 store 里，引用不额外占内存；以前存逐段 JSON
 * （外加按段对象缓存的 JSON），长对话等于整条历史在内存里放两遍，实测占到渲染进程 V8 堆的四成。
 * 比对时先比引用，引用不同才把新旧两段当场序列化比内容，序列化结果用完即丢。
 *
 * 基线只有两个来源，且都必须与库里实际内容逐段一致：
 * - 写盘成功：用这次写出的 payload 与宿主返回的 revision（`rememberSavedBaseline`）；
 * - 完整水合：用从库里读出的段与读取前后一致的 revision（`seedThreadSaveBaseline`），读出后被
 *   规范化改写过的段记成「未同步」，下一次增量必然重发，不会以改写后的内容冒充库内容。
 *
 * 对话释放、重新分页加载、删除时调用 `dropThreadSaveBaseline`：基线引用着整条对话的段对象，
 * 不清就会在对话释放后一直常驻。
 *
 * 不依赖 `chatPersistence`：后者在大量测试里被整体 mock，水合 / 释放路径直接从这里取函数，
 * 不受那些 mock 影响。
 */
import type { ChatSegment } from "../entities/chat/types";
import { captureAccountScopeToken, type AccountScopeToken } from "../platform/accountScope";

/** 一次写盘的快照：按序的段；`ids` 为 null 表示有段缺 id 或 id 重复，只能完整保存。 */
export interface SavePayload {
  segments: readonly ChatSegment[];
  ids: string[] | null;
}

/**
 * 库内正文处于 `revision` 时，每段的 JSON 与 `byId` 里对应段对象的 JSON 完全一致；
 * 值为 {@link UNSYNCED_SEGMENT} 的是未同步段（见上）。
 */
export interface SavedBaseline {
  threadId: string;
  revision: number;
  byId: Map<string, ChatSegment | null>;
}

export interface PatchDelta {
  upserts: string[];
  removedIds: string[];
}

/** 变化段超过这个比例时增量不划算，直接完整保存。 */
const PATCH_MAX_CHANGED_RATIO = 0.5;
/** 未同步段在基线里的占位：不等于任何段对象，下次增量必然重发该段。 */
const UNSYNCED_SEGMENT = null;

const _baselineByThread = new Map<string, SavedBaseline>();

export function scopedThreadKey(threadId: string, token: AccountScopeToken): string {
  return `${token.generation}:${token.principalKey}:${threadId}`;
}

/**
 * 一段写进库的 JSON。写盘（增量的 upserts 与完整保存）只经这里序列化，库里的文本与以前
 * 「按段缓存的 JSON」逐字相同：段对象不可变（store 只按下标替换整段，渲染侧的 memo 也依赖这一点），
 * 同一对象任何时候序列化结果都一样。
 */
export function serializeSegment(segment: ChatSegment): string {
  return JSON.stringify(segment);
}

/** 完整保存的正文：逐段 JSON 用逗号拼成数组文本。 */
export function serializeSegments(segments: readonly ChatSegment[]): string {
  return `[${segments.map(serializeSegment).join(",")}]`;
}

function segmentIdOf(segment: ChatSegment): string {
  return typeof segment.id === "string" ? segment.id : "";
}

export function savedBaselineFor(scopedKey: string): SavedBaseline | undefined {
  return _baselineByThread.get(scopedKey);
}

export function forgetSavedBaseline(scopedKey: string): void {
  _baselineByThread.delete(scopedKey);
}

/** 写盘成功后记下这次写出的内容；payload 不能精确比对（缺 id / 重复 id）时清掉基线。 */
export function rememberSavedBaseline(
  scopedKey: string,
  threadId: string,
  payload: SavePayload,
  revision: number,
): void {
  if (!payload.ids) {
    _baselineByThread.delete(scopedKey);
    return;
  }
  const byId = new Map<string, ChatSegment | null>();
  payload.ids.forEach((id, index) => byId.set(id, payload.segments[index]));
  _baselineByThread.set(scopedKey, { threadId, revision, byId });
}

/**
 * 完整水合后用从库里读出的段预置基线，让水合后第一次保存走增量。
 *
 * `persisted` 必须是库内正文在 `revision` 时读出的全部段（不含并回来的内存段）；
 * `isVerbatim` 判断某段是否原样来自库（未被读出时的规范化改写）。段缺 id 或 id 重复时
 * 不预置并清掉旧基线，第一次保存仍走完整保存。
 */
export function seedThreadSaveBaseline(
  threadId: string,
  persisted: readonly ChatSegment[],
  revision: number,
  isVerbatim: (segment: ChatSegment) => boolean,
): void {
  const token = captureAccountScopeToken();
  if (!token) return;
  const scopedKey = scopedThreadKey(threadId, token);
  if (!Number.isFinite(revision)) {
    _baselineByThread.delete(scopedKey);
    return;
  }
  const byId = new Map<string, ChatSegment | null>();
  for (const segment of persisted) {
    const id = segmentIdOf(segment);
    if (!id || byId.has(id)) {
      _baselineByThread.delete(scopedKey);
      return;
    }
    byId.set(id, isVerbatim(segment) ? segment : UNSYNCED_SEGMENT);
  }
  _baselineByThread.set(scopedKey, { threadId, revision, byId });
}

/** 释放 / 重新加载 / 删除对话时清掉它在所有账号作用域下的基线。 */
export function dropThreadSaveBaseline(threadId: string): void {
  for (const [scopedKey, baseline] of _baselineByThread) {
    if (baseline.threadId === threadId) _baselineByThread.delete(scopedKey);
  }
}

export function clearSaveBaselines(): void {
  _baselineByThread.clear();
}

/**
 * 这段是否与库里一致。引用相同直接算一致；引用不同但内容相同（重建出的新对象）时，把基线换成
 * 新对象——两者 JSON 相同，基线语义不变，下次比对直接命中引用，不再重复序列化。
 */
function matchesBaseline(baseline: SavedBaseline, id: string, segment: ChatSegment): boolean {
  const saved = baseline.byId.get(id);
  if (saved === segment) return true;
  if (!saved) return false;
  if (serializeSegment(saved) !== serializeSegment(segment)) return false;
  baseline.byId.set(id, segment);
  return true;
}

/** 与基线比较出变化段与被删的段 id；不能增量或变化过多时返回 null（改发完整保存）。 */
export function diffAgainst(payload: SavePayload, baseline: SavedBaseline): PatchDelta | null {
  const ids = payload.ids;
  if (!ids) return null;
  const current = new Set(ids);
  const removedIds = [...baseline.byId.keys()].filter((id) => !current.has(id));
  const maxChanged = Math.max(1, ids.length * PATCH_MAX_CHANGED_RATIO);
  if (removedIds.length > maxChanged) return null;
  const changed: ChatSegment[] = [];
  for (let index = 0; index < ids.length; index += 1) {
    const segment = payload.segments[index];
    if (matchesBaseline(baseline, ids[index], segment)) continue;
    changed.push(segment);
    // 已经注定改发完整保存：不再逐段序列化比对，完整保存会整条序列化一次。
    if (changed.length + removedIds.length > maxChanged) return null;
  }
  return { upserts: changed.map(serializeSegment), removedIds };
}

/** 回收前只接受严格的逐段同一对象；未知基线、改写、增删和重排都不能当作已落盘。 */
export function matchesSavedHistory(
  threadId: string,
  segments: readonly ChatSegment[],
  revision: number,
) {
  const token = captureAccountScopeToken();
  const baseline = token && savedBaselineFor(scopedThreadKey(threadId, token));
  if (!baseline || baseline.revision !== revision || baseline.byId.size !== segments.length)
    return false;
  let i = 0;
  for (const saved of baseline.byId.values()) {
    if (!saved || saved !== segments[i++]) return false;
  }
  return true;
}

/** 仅测试用：该对话在任一账号作用域下是否还留有基线。 */
export function hasThreadSaveBaselineForTest(threadId: string): boolean {
  for (const baseline of _baselineByThread.values()) {
    if (baseline.threadId === threadId) return true;
  }
  return false;
}
