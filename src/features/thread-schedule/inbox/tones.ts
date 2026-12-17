/** 定时项状态 / 运行状态 → 标签配色（只用 ToneTag / StatusTag 的语义档位）。 */
import type { StatusTagTone } from "../../../shared/ui/StatusTag";
import type { ToneTagTone } from "../../../shared/ui/ToneTag";
import { RUN_STATUS, SCHEDULE_STATUS } from "./constants";

const SCHEDULE_STATUS_TONE: Readonly<Record<string, ToneTagTone>> = {
  [SCHEDULE_STATUS.ACTIVE]: "success",
  [SCHEDULE_STATUS.PAUSED]: "warning",
  [SCHEDULE_STATUS.CANCELLED]: "neutral",
};

const RUN_STATUS_TONE: Readonly<Record<string, StatusTagTone>> = {
  [RUN_STATUS.QUEUED]: "run",
  [RUN_STATUS.CLAIMED]: "run",
  [RUN_STATUS.RUNNING]: "run",
  [RUN_STATUS.SUCCEEDED]: "ok",
  [RUN_STATUS.FAILED]: "bad",
  [RUN_STATUS.NEEDS_ATTENTION]: "wait",
  [RUN_STATUS.SKIPPED]: "off",
  [RUN_STATUS.CANCELLED]: "off",
};

export function scheduleStatusTone(status: string): ToneTagTone {
  return SCHEDULE_STATUS_TONE[status] ?? "neutral";
}

export function runStatusTone(status: string): StatusTagTone {
  return RUN_STATUS_TONE[status] ?? "off";
}
