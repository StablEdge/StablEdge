/**
 * 窗口聚焦 → 全量磁盘核对的节流（0.4.5 止血）。
 *
 * - 上一次聚焦核对还在跑：不叠第二次，只记下「跑完后再补一次」；
 * - 距上一次开始不足 {@link FOCUS_DISK_SYNC_MIN_INTERVAL_MS}：排一次尾随核对到间隔结束，
 *   窗口内再多的聚焦都并进这一次；
 * - 否则立即核对。
 *
 * 尾随核对保证「切到别的程序改了文件再切回来」最迟一个间隔后仍能发现改动。
 */
import { DISK_SYNC_SOURCE, FOCUS_DISK_SYNC_MIN_INTERVAL_MS } from "./constants";
import { notifyDiskChanged } from "./diskSync";

/** 从未核对过（第一次聚焦立即核对）。 */
const NEVER_STARTED = Number.NEGATIVE_INFINITY;

let lastStartedAt = NEVER_STARTED;
let inflight: Promise<void> | null = null;
let rerunAfterInflight = false;
let trailingTimer: ReturnType<typeof setTimeout> | null = null;

function start(): void {
  lastStartedAt = Date.now();
  const run = notifyDiskChanged(null, DISK_SYNC_SOURCE.FOCUS).finally(() => {
    if (inflight !== run) return;
    inflight = null;
    if (rerunAfterInflight) {
      rerunAfterInflight = false;
      requestFocusDiskSync();
    }
  });
  inflight = run;
}

function fireTrailing(): void {
  trailingTimer = null;
  if (inflight) rerunAfterInflight = true;
  else start();
}

/** 窗口聚焦（已防抖）后请求一次全量核对；按上面的规则节流、不重叠。 */
export function requestFocusDiskSync(): void {
  if (trailingTimer !== null || rerunAfterInflight) return;
  if (inflight) {
    rerunAfterInflight = true;
    return;
  }
  const wait = lastStartedAt + FOCUS_DISK_SYNC_MIN_INTERVAL_MS - Date.now();
  if (wait <= 0) start();
  else trailingTimer = setTimeout(fireTrailing, wait);
}

/** 仅测试用：清空节流状态。 */
export function resetFocusDiskSyncForTest(): void {
  if (trailingTimer !== null) clearTimeout(trailingTimer);
  trailingTimer = null;
  lastStartedAt = NEVER_STARTED;
  inflight = null;
  rerunAfterInflight = false;
}
