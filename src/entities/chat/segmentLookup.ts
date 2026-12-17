/**
 * 在整条对话的段数组里按 id 找段、按数组引用缓存整条扫描的结果。
 *
 * 为什么需要：store 选择器在每次 `set()` 后都会对所有挂载的组件重跑（包括隐藏的对话视图）。
 * 多路流并行时每秒有几十次 `set()`，若每轮气泡的选择器都 `segments.find(...)` 扫一遍
 * 十万段的长对话，主线程会被选择器本身占满（压测：选择器占主线程 60%，见
 * perf-harness/render-stall）。
 *
 * - `findSegmentById`：记住最近命中的下标，下次先看这些下标；段数组只按下标替换或在尾部追加，
 *   绝大多数查询 O(1)。同一段常在两个数组里被查（渲染页与完整段列表，下标不同），所以每个 id
 *   留几个候选下标，不会互相覆盖。都对不上（中间删段、重排）才退回整条扫描并记下新下标。
 *   结果与 `segments.find((s) => s.id === id)` 相同；唯一差别是同一数组里出现重复 id 时，
 *   提示命中的可能不是第一个（重复 id 本身是异常数据，写盘侧会改走完整保存）。
 *   某数组里找不到的 id 按数组引用记下，同一数组不再重复扫描。
 * - `memoBySegments`：整条扫描的派生值按数组引用缓存（WeakMap，数组释放即回收）。没在流式
 *   输出的对话数组引用不变，选择器重跑时直接命中。
 */

interface IdentifiedSegment {
  id?: unknown;
}

/** 提示表上限：超过就整表清空重来（只是提示，清掉只会多扫一次）。 */
const MAX_INDEX_HINTS = 8192;
/** 每个 id 保留的候选下标数。 */
const HINTS_PER_ID = 3;

const indexHints = new Map<string, number[]>();

function rememberIndex(id: string, index: number): void {
  const hints = indexHints.get(id);
  if (hints) {
    hints.unshift(index);
    if (hints.length > HINTS_PER_ID) hints.length = HINTS_PER_ID;
    return;
  }
  if (indexHints.size >= MAX_INDEX_HINTS) indexHints.clear();
  indexHints.set(id, [index]);
}
const missesByArray = new WeakMap<readonly unknown[], Set<string>>();

export function findSegmentById<T extends IdentifiedSegment>(
  segments: readonly T[] | null | undefined,
  id: string | null | undefined,
): T | undefined {
  if (!segments || !id) return undefined;
  const hints = indexHints.get(id);
  if (hints) {
    for (const hint of hints) {
      if (hint < segments.length && segments[hint].id === id) return segments[hint];
    }
  }
  const misses = missesByArray.get(segments);
  if (misses?.has(id)) return undefined;
  for (let index = 0; index < segments.length; index += 1) {
    if (segments[index].id === id) {
      rememberIndex(id, index);
      return segments[index];
    }
  }
  if (misses) misses.add(id);
  else missesByArray.set(segments, new Set([id]));
  return undefined;
}

/** 按段数组引用缓存 `compute` 的结果；`compute` 必须只依赖数组内容。 */
export function memoBySegments<T, R>(
  compute: (segments: readonly T[]) => R,
): (segments: readonly T[]) => R {
  const cache = new WeakMap<readonly T[], R>();
  return (segments) => {
    if (cache.has(segments)) return cache.get(segments) as R;
    const result = compute(segments);
    cache.set(segments, result);
    return result;
  };
}

/** 仅测试用：清空下标提示。 */
export function resetSegmentLookupForTest(): void {
  indexHints.clear();
}
