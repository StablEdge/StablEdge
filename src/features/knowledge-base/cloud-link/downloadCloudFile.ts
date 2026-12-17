/**
 * 云盘文件「下载 / 另存为」：宿主 `cloud_drive_download` 流式落盘，前端只选位置和提示结果。
 *
 * - 下载：`destPath = null`，宿主存到系统下载目录（重名追加 ` (n)`）。
 * - 另存为：先经 `src/platform/dialog` 弹系统「另存为」，用户取消就什么都不做。
 * 宿主对最终路径过 Security Gateway 写入裁决；越界、白名单外的 307 都由宿主拒绝。
 */
import { i18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { pickSaveFilePath } from "../../../platform/dialog";
import { ERROR_CODE } from "../../../platform/errorCodes";
import { CommandError, invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { useSystemReminderStore } from "../../system-reminders";
import { revealPath } from "../../open-with/openWith";
import { CLOUD_DOWNLOAD_TOAST_ID_PREFIX, CLOUD_DOWNLOAD_TOAST_MS } from "./constants";

export interface CloudDownloadTarget {
  uuid: string;
  name: string;
}

export type CloudDownloadMode = "download" | "saveAs";

const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, { ns: "kb", ...options });

function failureText(error: unknown): string {
  if (!CommandError.is(error)) return t("cloud.download.error.generic");
  const key = `cloud.download.error.${error.code}`;
  return i18n.exists(key, { ns: "kb" }) ? t(key) : t("cloud.download.error.generic");
}

function notify(
  id: string,
  reminder: {
    tone: "info" | "warning";
    title: string;
    message: string;
    action?: () => Promise<void>;
  },
) {
  useSystemReminderStore.getState().upsert({
    id: `${CLOUD_DOWNLOAD_TOAST_ID_PREFIX}${id}`,
    autoDismissMs: CLOUD_DOWNLOAD_TOAST_MS,
    ...reminder,
  });
}

/** 返回写入的本机路径；用户取消（另存为对话框或下载中取消）时返回 null。 */
export async function downloadCloudFile(
  file: CloudDownloadTarget,
  mode: CloudDownloadMode,
): Promise<string | null> {
  let destPath: string | null = null;
  if (mode === "saveAs") {
    destPath = await pickSaveFilePath({
      title: t("cloud.download.saveAsTitle"),
      defaultPath: file.name,
    });
    if (!destPath) return null;
  }
  const requestId = crypto.randomUUID();
  try {
    const result = await invokeCmd(CMD.CLOUD_DRIVE_DOWNLOAD, {
      objectUuid: file.uuid,
      requestId,
      destPath,
    });
    notify(file.uuid, {
      tone: "info",
      title: t("cloud.download.done", { name: result.fileName }),
      message: t("cloud.download.reveal"),
      action: () => revealPath(result.path),
    });
    return result.path;
  } catch (error) {
    if (CommandError.is(error) && error.code === ERROR_CODE.CLOUD_DRIVE_CANCELLED) return null;
    logger.warn("[cloud-drive] 下载失败", file.uuid, error);
    notify(file.uuid, {
      tone: "warning",
      title: t("cloud.download.failed", { name: file.name }),
      message: failureText(error),
    });
    return null;
  }
}
