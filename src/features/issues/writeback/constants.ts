/** 回写来源（Q175-D4）界面常量：详情右栏「做完回写到」、确认弹窗、列表行提示。 */
import type { WritebackState } from "../../../platform/issueWritebackCommands";

/** i18n key 前缀（namespace 同任务页 `pages`）。 */
export const WRITEBACK_I18N_PREFIX = "issues.writeback";
/** 来源名沿用待接入的来源文案。 */
export const WRITEBACK_SOURCE_KEY_PREFIX = "issues.intake.source.";

/** 还能在弹窗里改正文、确认发送的状态。 */
export const WRITEBACK_EDITABLE_STATES: readonly WritebackState[] = ["draft"];
/** 已在发送路上（排队 / 发送中），不能再改、也不能新开一条。 */
export const WRITEBACK_IN_FLIGHT_STATES: readonly WritebackState[] = ["pending", "claimed"];
/** 发送失败：可以重试，也可以选不回写。 */
export const WRITEBACK_FAILED_STATE: WritebackState = "failed";
/** 草稿或发送失败时可以点「不回写」。 */
export const WRITEBACK_SKIPPABLE_STATES: readonly WritebackState[] = ["draft", "failed"];

/** 弹窗正文框的行数。 */
export const WRITEBACK_BODY_ROWS = 6;

export const WRITEBACK_ROW_CLASS = "flex min-h-7 flex-wrap items-center gap-2";
export const WRITEBACK_META_CLASS = "break-words text-caption text-fg-muted";
export const WRITEBACK_FIELD_LABEL_CLASS = "text-caption text-fg-muted";
export const WRITEBACK_FIELD_VALUE_CLASS = "break-all text-caption text-fg-secondary";
export const WRITEBACK_COUNT_CLASS = "text-micro tabular-nums text-fg-subtle";
export const WRITEBACK_COUNT_OVER_CLASS = "text-micro tabular-nums text-danger";
