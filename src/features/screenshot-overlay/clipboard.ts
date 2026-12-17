/**
 * 完成时顺带把截图复制到系统剪贴板（Q-251）。
 *
 * 在框选窗口里、点「完成」的同一次用户操作中写：此时窗口有焦点，网页剪贴板接口允许写图片。
 * 失败只记日志，不挡提交、不弹提示。
 */
import { logger } from "../../platform/log";
import { EXPORT_MIME } from "./constants";

/** 把 PNG 写进剪贴板；成功返回 true，失败（接口不可用、被拒）返回 false。 */
export async function copyPngToClipboard(blob: Blob): Promise<boolean> {
  try {
    if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
      logger.warn("[screenshot-overlay] clipboard image write unavailable");
      return false;
    }
    await navigator.clipboard.write([new ClipboardItem({ [EXPORT_MIME]: blob })]);
    return true;
  } catch (error) {
    logger.warn("[screenshot-overlay] copy to clipboard failed", error);
    return false;
  }
}
