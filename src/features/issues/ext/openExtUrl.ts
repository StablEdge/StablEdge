import { logger } from "../../../platform/log";
import { openExternal } from "../../../platform/shell";

/** 外部条目的平台链接用系统浏览器打开；打不开只记日志。 */
export function openExtUrl(url: string): void {
  openExternal(url).catch((error: unknown) => {
    logger.warn("[issues] open ext url failed", { error });
  });
}
