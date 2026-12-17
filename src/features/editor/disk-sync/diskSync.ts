/**
 * 磁盘变化同步的统一入口 `notifyDiskChanged(paths, source)`。
 *
 * 每次依次做三件事，全部先 stat、变了才动：
 * 1. 打开的编辑器标签：未修改的标签按修改时间 / 大小核对，变了才重读；dirty 不覆盖；
 *    路径已知时只核对命中的标签（及上级目录命中的），路径未知才全量；
 * 2. 内置浏览器里的本地 HTML 预览：页面或它引用的资源变了才重载；
 * 3. 编辑器里的内嵌 HTML 预览：依赖的 CSS / 图片变了就重新内联。
 *
 * 触发点：工具结果刷新、子代理写盘、用户保存、一轮对话结束、窗口重新聚焦、文件监听事件。
 * 同一时刻只跑一批；运行期间到达的请求合并成一次尾随批次（路径未知者整批按全量处理），
 * 密集的监听事件不会叠出并发的重读。
 */
import { logger } from "../../../platform/log";
import { useEditorStore } from "../../../stores/editorStore";
import { reloadChangedLocalPreviews } from "../../../stores/localPreviewReload";
import { DISK_SYNC_ALL_PATHS, DISK_SYNC_LOG_PREFIX, type DiskSyncSource } from "./constants";
import { setDiskSyncHandler } from "./diskSyncBus";
import { refreshInlinePreviews } from "./inlinePreviewRegistry";

export { DISK_SYNC_SOURCE, type DiskSyncSource } from "./constants";

interface PendingBatch {
  /** null = 全量。 */
  paths: Set<string> | null;
  sources: Set<DiskSyncSource>;
  waiters: Array<() => void>;
}

let running: Promise<void> | null = null;
let pending: PendingBatch | null = null;

async function runBatch(paths: readonly string[] | null, source: string): Promise<void> {
  const [editors, browsers, inline] = await Promise.all([
    useEditorStore
      .getState()
      .reloadOpenFromDisk(paths)
      .catch(() => 0),
    reloadChangedLocalPreviews(paths).catch(() => 0),
    refreshInlinePreviews(paths).catch(() => 0),
  ]);
  // 只记数量，不记路径（路径可能含用户目录名）。
  logger.info(
    `${DISK_SYNC_LOG_PREFIX} source=${source} paths=${paths ? paths.length : DISK_SYNC_ALL_PATHS} ` +
      `editors=${editors} browsers=${browsers} inline=${inline}`,
  );
}

function drain(): void {
  const batch = pending;
  pending = null;
  if (!batch) {
    running = null;
    return;
  }
  const paths = batch.paths ? [...batch.paths] : null;
  running = runBatch(paths, [...batch.sources].join("+")).finally(() => {
    for (const resolve of batch.waiters) resolve();
    drain();
  });
}

/**
 * 通知磁盘可能变了。`paths` 为 null 表示改动路径未知（全量按 stat 核对）。
 * 返回的 Promise 在包含本次请求的那一批处理完后落定。
 */
export function notifyDiskChanged(
  paths: readonly string[] | null,
  source: DiskSyncSource,
): Promise<void> {
  const cleaned = paths?.map((path) => path.trim()).filter(Boolean) ?? null;
  return new Promise<void>((resolve) => {
    if (!pending) pending = { paths: new Set(), sources: new Set(), waiters: [] };
    const batch = pending;
    if (cleaned === null || batch.paths === null) batch.paths = null;
    else for (const path of cleaned) batch.paths.add(path);
    batch.sources.add(source);
    batch.waiters.push(resolve);
    if (!running) drain();
  });
}

/** 仅测试用：清空排队状态。 */
export function resetDiskSyncForTest(): void {
  running = null;
  pending = null;
}

// 编辑器 store 的保存动作经无依赖的转发层调用这里（避免循环依赖）。
setDiskSyncHandler(notifyDiskChanged);
