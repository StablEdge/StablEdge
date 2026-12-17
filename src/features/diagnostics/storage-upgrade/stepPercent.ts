import type { StorageUpgradeProgress } from "../../../api/diagnostics";

/** 当前阶段的完成比例（0–100）；没有可计数进度时返回 null，显示不确定进度。 */
export function stepPercent(progress: StorageUpgradeProgress): number | null {
  if (progress.total <= 0) return null;
  return Math.min(100, Math.floor((progress.done / progress.total) * 100));
}

/** 各阶段在总进度环上占的区间：清理遗留日志只删一个文件，备份快、转换占大头，启动收尾只留一小段。 */
const PHASE_RANGE: Record<StorageUpgradeProgress["phase"], [number, number]> = {
  preparing: [0, 0],
  cleanup: [0, 3],
  backup: [3, 15],
  convert: [15, 95],
  starting: [95, 99],
};

/** 总进度（0–99）。全部完成时页面直接消失，不显示 100。 */
export function overallPercent(progress: StorageUpgradeProgress): number {
  const [from, to] = PHASE_RANGE[progress.phase];
  const step = stepPercent(progress) ?? 0;
  return Math.floor(from + ((to - from) * step) / 100);
}
