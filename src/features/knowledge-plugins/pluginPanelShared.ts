import { CommandError } from "../../platform/invoke";

export const CHIP_CLASS = "rounded bg-surface-active px-1.5 py-0.5 text-micro text-fg-muted";

/** 插件详情行尾的次要按钮（允许 / 撤销等）。 */
export const DETAIL_ACTION_CLASS =
  "rounded-button border border-line px-3 py-1 text-caption text-fg transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50";

export function permissionFailureContext(reason: unknown) {
  if (CommandError.is(reason)) {
    return {
      code: reason.code,
      message: reason.message,
      retryable: reason.retryable,
    };
  }
  return { reason };
}
