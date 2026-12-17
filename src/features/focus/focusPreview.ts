/** 选目标时卡片上的缩略图：向宿主取一张，取不到（最小化、已关闭）为 `null`。 */
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import type { FocusTarget } from "./focusTargets";

const PREVIEW_WIDTH = 360;

export async function fetchPreview(target: FocusTarget): Promise<string | null> {
  try {
    return await invokeCmd(CMD.FOCUS_PREVIEW, { target, maxWidth: PREVIEW_WIDTH });
  } catch (error) {
    logger.debug("focus preview unavailable:", error);
    return null;
  }
}
