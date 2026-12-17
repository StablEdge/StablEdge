/**
 * 运行状态 → 文案与配色，带未知状态兜底（前端空值审查 C2）。后台新增了状态、旧记录或坏数据里
 * 出现表外的值时，`RUN_STATUS_META[status]` 是 undefined，`meta.className` 会让整张卡片抛错。
 */
import { RUN_STATUS_META } from "./constants";

export type RunStatusMeta = (typeof RUN_STATUS_META)[keyof typeof RUN_STATUS_META];

export const UNKNOWN_RUN_STATUS_META: RunStatusMeta = {
  labelKey: "status.unknown",
  className: "text-fg-subtle",
};

export function runStatusMeta(status: unknown): RunStatusMeta {
  const known =
    typeof status === "string" && Object.prototype.hasOwnProperty.call(RUN_STATUS_META, status);
  if (!known) return UNKNOWN_RUN_STATUS_META;
  return RUN_STATUS_META[status as keyof typeof RUN_STATUS_META];
}
