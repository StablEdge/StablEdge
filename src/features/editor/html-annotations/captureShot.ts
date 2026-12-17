/**
 * 注释截图：调宿主 `html_annotation_capture` 把元素那块画面存成对话附件，返回附件路径。
 *
 * 截图是锦上添花：任何失败都只让这条注释不带截图，注释照样加进输入框。
 * - `UNSUPPORTED`（非 Windows，没有 WebView 原生快照）→ 静默跳过；
 * - `TOO_LARGE` → 按 `HTML_ANNOTATION_SHOT_QUALITIES` 降一档质量重试一次，还超就抛
 *   `ShotTooLargeError`（调用方据此提示「截图过大」，注释照加）；
 * - 其他错误 → 记 warn 后放弃。
 *
 * 整条消息的字节额度见 `shotBudget.ts`。
 */
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { CommandError, invokeCmd } from "../../../platform/invoke";
import { HTML_ANNOTATION_ERROR } from "../../../platform/htmlAnnotationErrorCodes";
import { logger } from "../../../platform/log";
import { HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES } from "../../../generated/htmlAnnotationProtocol";
import { HTML_ANNOTATION_SHOT_QUALITIES } from "./constants";
import { ShotTooLargeError } from "./shotBudget";

/** 主窗口视口里的 CSS 像素区域。 */
export interface ShotRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

function codeOf(err: unknown): string | null {
  return CommandError.is(err) ? err.code : null;
}

/**
 * 截取 `region`。`usedBytes` 是这条消息里已带截图的实际字节数，已到整条消息上限就不再截
 *（还有余量时先截，是否放得下由调用方按实际字节判断）。
 * 返回附件路径；不带截图时返回 null；降质量后仍超单张上限抛 `ShotTooLargeError`。
 */
export async function captureAnnotationShot(
  threadId: string,
  region: ShotRegion,
  usedBytes: number,
): Promise<string | null> {
  if (usedBytes >= HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES) return null;
  if (region.width <= 0 || region.height <= 0) return null;
  for (const quality of HTML_ANNOTATION_SHOT_QUALITIES) {
    try {
      const record = await invokeCmd(CMD.HTML_ANNOTATION_CAPTURE, {
        request: {
          threadId,
          x: Math.round(region.x),
          y: Math.round(region.y),
          width: Math.round(region.width),
          height: Math.round(region.height),
          viewportWidth: Math.round(window.innerWidth),
          quality,
        },
        scopeToken: requireAccountScopeToken(),
      });
      return record.stored_path || null;
    } catch (err) {
      const code = codeOf(err);
      if (code === HTML_ANNOTATION_ERROR.HTML_ANNOTATION_CAPTURE_TOO_LARGE) continue;
      if (code !== HTML_ANNOTATION_ERROR.HTML_ANNOTATION_CAPTURE_UNSUPPORTED) {
        logger.warn("[html-annotation] capture failed", code ?? String(err));
      }
      return null;
    }
  }
  throw new ShotTooLargeError();
}
