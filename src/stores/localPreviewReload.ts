/**
 * 本地 HTML 预览（`file://` 浏览器标签）随磁盘改动自动重载。
 *
 * 浏览器标签的 URL 不随文件内容变化，WebView 不会自己重新加载；agent 改写同名
 * HTML 后页面会一直停在旧内容。影响范围是「页面 + 页面引用的本地资源」：
 * 页面里 `link[href]`、`script[src]`、`img[src]` 等相对引用（含 `../`）解析成绝对路径，
 * 和页面一起记一份修改时间快照。
 * - 已知改动路径：命中页面或依赖，且快照确实变了（或之前没见过）才重载；
 * - 未知路径（终端命令、文件监听、窗口聚焦）：比较快照，变了才重载。
 * 同目录下页面没引用的文件变化不会触发重载。
 *
 * 另外沿引用链递归收集页面用到的 html / css / js（见 `previewChain.ts`：js 模块互相
 * import、css @import、iframe 里的页面），和直接依赖一起记快照。只命中链上文件的改动
 * 防抖 {@link PREVIEW_CHAIN_RELOAD_DEBOUNCE_MS} 后重载；链上的贴图、模型不监控（页面 html 自己直接
 * 引用的 img / video 仍在直接依赖里，照旧立即重载）。
 *
 * 只处理 hot 标签：cold 标签下次激活时本来就会重新加载。
 *
 * 「直接依赖 + 引用链」按标签缓存（解析要读最多几百个文件），只在这些情况重建：改动路径未知；
 * 改动命中缓存里的 html / css / js（它们的引用可能变了）；标签刚变成 hot 或换了页面（没有缓存）。
 * 标签关闭或变 cold 时缓存随快照一起清掉。改动全部落在缓存之外时连 stat 都不做。
 */
import { BROWSER_TAB_STATE } from "../components/editor/constants";
import { useEditorStore } from "./editorStore";
import { isBrowserTab, type BrowserEditorTab } from "./editorTabs";
import { readHtmlDependencies } from "../features/editor/disk-sync/htmlDependencies";
import { chainFileKind, collectPreviewChain } from "../features/editor/disk-sync/previewChain";
import { diskPathKey } from "../features/editor/disk-sync/diskPathKey";
import { PREVIEW_CHAIN_RELOAD_DEBOUNCE_MS } from "../features/editor/disk-sync/constants";
import {
  diskSnapshotChanged,
  takeDiskSnapshot,
  touchesAny,
  type DiskSnapshot,
} from "../features/editor/disk-sync/diskSnapshot";

const FILE_URL_PREFIX = "file:";
const FILE_URL_DRIVE_PATH_RE = /^\/[a-zA-Z]:/;

/** 每个预览标签上次看到的「页面 + 依赖」修改时间快照。 */
const snapshotByTab = new Map<string, DiskSnapshot>();

/** 一个标签缓存的监控集合：页面路径键（换页面即失效）、直接依赖、引用链。 */
interface WatchSets {
  pageKey: string;
  direct: string[];
  chain: string[];
}

/** 每个预览标签上次解析出的监控集合。 */
const watchSetsByTab = new Map<string, WatchSets>();

/** 只命中引用链的改动：每个标签一个待触发的防抖重载。 */
const chainReloadTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** 一次判定的结果：立即重载、防抖后重载、不重载。 */
const RELOAD_DECISION = { NOW: "now", DEBOUNCED: "debounced", NONE: "none" } as const;
type ReloadDecision = (typeof RELOAD_DECISION)[keyof typeof RELOAD_DECISION];

/** `file://` URL → 本地绝对路径（`absolutePathToFileUrl` 的逆运算）；非 file URL 返回 null。 */
export function fileUrlToLocalPath(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== FILE_URL_PREFIX) return null;
  const pathname = decodeURIComponent(parsed.pathname);
  if (parsed.host) return `//${parsed.host}${pathname}`;
  return FILE_URL_DRIVE_PATH_RE.test(pathname) ? pathname.slice(1) : pathname;
}

/** 页面自身 + 它引用的本地资源（读盘解析）。 */
export async function localPreviewWatchList(pagePath: string): Promise<string[]> {
  return [pagePath, ...(await readHtmlDependencies(pagePath))];
}

/** 改动是否影响该页面：只看页面本身与它引用的本地资源（`watched` 由调用方给出）。 */
export function affectsLocalPreview(
  watched: readonly string[],
  changedPaths: readonly string[],
): boolean {
  return touchesAny(changedPaths, watched);
}

/** 直接依赖之外、沿引用链递归找到的 html / css / js。 */
export async function localPreviewChainList(pagePath: string): Promise<string[]> {
  return (await collectPreviewChain(pagePath)).files;
}

async function buildWatchSets(tabId: string, pagePath: string): Promise<WatchSets> {
  const [direct, chain] = await Promise.all([
    localPreviewWatchList(pagePath),
    localPreviewChainList(pagePath),
  ]);
  const sets = { pageKey: diskPathKey(pagePath), direct, chain };
  watchSetsByTab.set(tabId, sets);
  return sets;
}

/** 改动里有没有缓存集合里的 html / css / js（它们的引用可能变了，需要重新解析）。 */
function touchesParsedFile(sets: WatchSets, changedPaths: readonly string[]): boolean {
  const parsed = [...sets.direct, ...sets.chain].filter((path) => chainFileKind(path) !== null);
  return touchesAny(changedPaths, parsed);
}

/**
 * 取标签的监控集合：没有缓存、换了页面、改动未知、或改动命中已解析的 html / css / js 时重建，
 * 否则用缓存。
 */
async function watchSetsFor(
  tabId: string,
  pagePath: string,
  changedPaths: readonly string[] | null,
): Promise<WatchSets> {
  const cached = watchSetsByTab.get(tabId);
  const stale =
    !cached ||
    cached.pageKey !== diskPathKey(pagePath) ||
    !changedPaths ||
    touchesParsedFile(cached, changedPaths);
  return stale ? buildWatchSets(tabId, pagePath) : cached;
}

async function reloadDecision(
  tab: BrowserEditorTab,
  pagePath: string,
  changedPaths: readonly string[] | null,
): Promise<ReloadDecision> {
  const hadSnapshot = snapshotByTab.has(tab.id);
  const { direct, chain } = await watchSetsFor(tab.id, pagePath, changedPaths);
  // 已有基线、改动全部落在监控集合之外：不可能影响这个页面，连 stat 也省掉。
  if (hadSnapshot && changedPaths && !touchesAny(changedPaths, [...direct, ...chain])) {
    return RELOAD_DECISION.NONE;
  }
  const next = await takeDiskSnapshot([...direct, ...chain]);
  const previous = snapshotByTab.get(tab.id);
  snapshotByTab.set(tab.id, next);
  // 首次见到该标签时没有基线，无法判断是否已变，宁可多刷新一次也不漏掉改动。
  const changed = !previous || diskSnapshotChanged(previous, next);
  if (!changed) return RELOAD_DECISION.NONE;
  if (!changedPaths) return RELOAD_DECISION.NOW;
  if (affectsLocalPreview(direct, changedPaths)) return RELOAD_DECISION.NOW;
  return touchesAny(changedPaths, chain) ? RELOAD_DECISION.DEBOUNCED : RELOAD_DECISION.NONE;
}

function cancelChainReload(tabId: string): void {
  const timer = chainReloadTimers.get(tabId);
  if (timer !== undefined) clearTimeout(timer);
  chainReloadTimers.delete(tabId);
}

function reloadNow(tabId: string): void {
  cancelChainReload(tabId);
  useEditorStore.getState().reloadBrowserTab(tabId);
}

/** 引用链上的改动：防抖期内再来改动就重新计时；到点时标签仍是 hot 才重载。 */
function scheduleChainReload(tabId: string): void {
  cancelChainReload(tabId);
  const timer = setTimeout(() => {
    chainReloadTimers.delete(tabId);
    if (hotPreviews().some((tab) => tab.id === tabId)) {
      useEditorStore.getState().reloadBrowserTab(tabId);
    }
  }, PREVIEW_CHAIN_RELOAD_DEBOUNCE_MS);
  chainReloadTimers.set(tabId, timer);
}

function hotPreviews(): BrowserEditorTab[] {
  return useEditorStore
    .getState()
    .tabs.filter(
      (tab): tab is BrowserEditorTab =>
        isBrowserTab(tab) &&
        tab.state === BROWSER_TAB_STATE.HOT &&
        tab.url.startsWith(FILE_URL_PREFIX),
    );
}

/**
 * 重载受影响的本地 HTML 预览标签，返回立即重载的标签数（防抖后才重载的不计）。`changedPaths` 为 null 表示改动路径
 * 未知（整树刷新）。
 */
export async function reloadChangedLocalPreviews(
  changedPaths: readonly string[] | null,
): Promise<number> {
  const previews = hotPreviews();
  const liveIds = new Set(previews.map((tab) => tab.id));
  for (const id of snapshotByTab.keys()) {
    if (!liveIds.has(id)) snapshotByTab.delete(id);
  }
  // 关掉或变 cold 的标签清缓存；之后再变 hot 时没有缓存，会重新解析。
  for (const id of watchSetsByTab.keys()) {
    if (!liveIds.has(id)) watchSetsByTab.delete(id);
  }
  for (const id of chainReloadTimers.keys()) {
    if (!liveIds.has(id)) cancelChainReload(id);
  }
  const reloaded = await Promise.all(
    previews.map(async (tab) => {
      const pagePath = fileUrlToLocalPath(tab.url);
      if (!pagePath) return false;
      const decision = await reloadDecision(tab, pagePath, changedPaths);
      if (decision === RELOAD_DECISION.DEBOUNCED) scheduleChainReload(tab.id);
      if (decision !== RELOAD_DECISION.NOW) return false;
      reloadNow(tab.id);
      return true;
    }),
  );
  return reloaded.filter(Boolean).length;
}

/**
 * 记下标签当前的「页面 + 依赖」快照作为基线（新开预览标签时调用），之后再打开或刷新时
 * 只在真的变了才重载。
 */
export async function recordLocalPreviewBaseline(tabId: string, pagePath: string): Promise<void> {
  const { direct, chain } = await buildWatchSets(tabId, pagePath);
  snapshotByTab.set(tabId, await takeDiskSnapshot([...direct, ...chain]));
}

/** 单个预览标签：页面或依赖相对基线有变化就重载（hot 才处理），返回是否重载。 */
export async function reloadLocalPreviewIfChanged(tabId: string): Promise<boolean> {
  const tab = hotPreviews().find((candidate) => candidate.id === tabId);
  const pagePath = tab ? fileUrlToLocalPath(tab.url) : null;
  if (!tab || !pagePath) return false;
  if ((await reloadDecision(tab, pagePath, null)) !== RELOAD_DECISION.NOW) return false;
  reloadNow(tab.id);
  return true;
}

/** 仅测试用：该标签是否缓存了监控集合。 */
export function hasCachedWatchSetsForTest(tabId: string): boolean {
  return watchSetsByTab.has(tabId);
}

/** 仅测试用：清空修改时间基线、监控集合缓存与待触发的防抖重载。 */
export function resetLocalPreviewReloadForTest(): void {
  snapshotByTab.clear();
  watchSetsByTab.clear();
  for (const id of [...chainReloadTimers.keys()]) cancelChainReload(id);
}
