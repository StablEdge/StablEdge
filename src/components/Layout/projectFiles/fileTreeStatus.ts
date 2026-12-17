/**
 * 文件树状态徽标的纯聚合逻辑（无 React / Monaco / Zustand 依赖，可单测）。
 *
 * 三类来源按优先级合并为单一状态：`error > warning > diff`。
 * - 文件节点：按精确路径匹配；
 * - 目录节点：按路径前缀向上冒泡（任一子孙命中即命中）。
 *
 * 路径归一：统一分隔符为 `/` 并去掉尾部分隔符，消除 Windows 反斜杠 / git
 * 正斜杠 / 尾随分隔符带来的比较差异（不做大小写折叠，避免误并不同文件）。
 *
 * 查询走按表建的索引：文件树每个节点、每次 store 变化都会查一次，逐条扫表时
 * 未跟踪文件多的仓库（如没被忽略的 venv，3 万多条）一个节点就要十几毫秒，挂着上百个
 * 节点时每次 git 刷新 / 定位都卡几秒。索引按表对象缓存，每张表只建一次；这些表都由
 * store 以不可变方式整体替换（gitStatusSnapshot / editorMarkerActions），不会原地改。
 */

/** 单个节点的合并状态；`null` 表示无任何徽标。 */
export type NodeStatus = "error" | "warning" | "diff" | null;

/** 归一化路径：分隔符统一为 `/`，去尾部分隔符。 */
function normalize(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "");
}

/** 一张路径表的查询索引。 */
interface PathIndex {
  /** 归一化路径 → 表中第一条归一化后等于它的键的值（与逐条扫表的先到先得一致）。 */
  exact: Map<string, unknown>;
  /** 所有键的严格祖先目录（归一化，按 `/` 切出的每一级前缀）。 */
  ancestors: Set<string>;
}

const indexCache = new WeakMap<object, PathIndex>();

function buildIndex(map: Record<string, unknown>): PathIndex {
  const exact = new Map<string, unknown>();
  const ancestors = new Set<string>();
  for (const [key, value] of Object.entries(map)) {
    const nk = normalize(key);
    if (!exact.has(nk)) exact.set(nk, value);
    // 从最深一级往上加；某级已在集合里，说明它的上级在加它时都已加过。
    for (let i = nk.lastIndexOf("/"); i >= 0; i = i > 0 ? nk.lastIndexOf("/", i - 1) : -1) {
      const dir = nk.slice(0, i);
      if (ancestors.has(dir)) break;
      ancestors.add(dir);
    }
  }
  return { exact, ancestors };
}

function indexFor(map: Record<string, unknown>): PathIndex {
  let index = indexCache.get(map);
  if (!index) {
    index = buildIndex(map);
    indexCache.set(map, index);
  }
  return index;
}

/**
 * `map` 中是否存在命中 `path` 的键。
 * - `isDir = false`：精确相等；
 * - `isDir = true`：相等或位于 `path/` 前缀之下。
 */
export function hasMatch(map: Record<string, unknown>, path: string, isDir: boolean): boolean {
  const norm = normalize(path);
  const index = indexFor(map);
  return index.exact.has(norm) || (isDir && index.ancestors.has(norm));
}

/**
 * 取 `map` 中按归一化路径精确命中 `path` 的值；未命中返回 `undefined`。
 *
 * 用于按绝对路径取该文件在某状态表（如 git 改动表）中的值，兼容 Windows
 * 反斜杠 / git 正斜杠 / 尾随分隔符带来的比较差异（不做大小写折叠）。
 */
export function valueForPath<T>(map: Record<string, T>, path: string): T | undefined {
  return indexFor(map).exact.get(normalize(path)) as T | undefined;
}

/** error / warning 两级 marker 的合并状态（error 优先）。 */
export function markerStatus(
  errors: Record<string, number>,
  warnings: Record<string, number>,
  path: string,
  isDir: boolean,
): "error" | "warning" | null {
  if (hasMatch(errors, path, isDir)) return "error";
  if (hasMatch(warnings, path, isDir)) return "warning";
  return null;
}

/** git 改动的 diff 状态。 */
export function diffStatus(
  changes: Record<string, unknown>,
  path: string,
  isDir: boolean,
): "diff" | null {
  return hasMatch(changes, path, isDir) ? "diff" : null;
}

/** 三类来源合并为单一状态：`error > warning > diff`。 */
export function aggregateStatus(
  errors: Record<string, number>,
  warnings: Record<string, number>,
  changes: Record<string, unknown>,
  path: string,
  isDir: boolean,
): NodeStatus {
  return markerStatus(errors, warnings, path, isDir) ?? diffStatus(changes, path, isDir);
}
