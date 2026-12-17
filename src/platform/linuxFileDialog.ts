/**
 * Linux 的系统文件选择框：经宿主命令 `native_file_dialog_pick` 在 GTK 主线程上建，父窗口是本窗口
 * （补录 #14：对话框插件在 Linux 上不设父窗口，框不跟着窗口；它另起的 GTK 线程还会和主线程抢事件，
 * 路径栏回车不生效）。只有 `dialog.ts` 调这里，Windows / macOS 不走。
 *
 * 宿主命令失败时返回 `FALLBACK`，`dialog.ts` 退回对话框插件，不让用户因此选不了文件。
 */
import type { NativeFileDialogFilter, NativeFileDialogKind } from "../generated/commands";
import { isLinuxHost } from "./hostPlatform";
import { invokeCmd } from "./invoke";
import { LINUX_CMD } from "./linuxCommands";
import { logger } from "./log";

/** 宿主文件框不可用，调用方改走对话框插件。 */
export const FALLBACK = Symbol("linux-file-dialog-fallback");

/** 与 `dialog.ts` 各入口的选项同形（`recursive` 只影响插件的作用域登记，这里用不到）。 */
export interface LinuxFileDialogOptions {
  title?: string;
  defaultPath?: string;
  filters?: NativeFileDialogFilter[];
}

/** 当前窗口是否用宿主文件框（只有 Linux）。 */
export function usesLinuxFileDialog(): boolean {
  return isLinuxHost();
}

/**
 * 弹宿主文件框。取消为 `null`，选中为绝对路径列表（单选也是一项）；宿主出错为 `FALLBACK`。
 */
export async function pickWithLinuxDialog(
  kind: NativeFileDialogKind,
  options: LinuxFileDialogOptions,
): Promise<string[] | null | typeof FALLBACK> {
  try {
    return await invokeCmd(LINUX_CMD.NATIVE_FILE_DIALOG_PICK, {
      request: {
        kind,
        title: options.title ?? null,
        defaultPath: options.defaultPath ?? null,
        filters: options.filters ?? [],
      },
    });
  } catch (error) {
    logger.warn(`宿主文件选择框不可用，改用对话框插件: ${String(error)}`);
    return FALLBACK;
  }
}
