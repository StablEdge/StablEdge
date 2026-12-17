import { emitUiEvent } from "../../platform/emit";
import { EVENT } from "../../platform/events";
import { logger } from "../../platform/log";
import { requestAbilityFocus } from "../../stores/abilityFocusRequestStore";
import type { CapabilityHit } from "./capabilitySearch";

/**
 * 顶部搜索点中设置 / 插件 / 技能后的去向：设置走既有的 `open_settings` 深链切 tab；
 * 插件和技能投递跨页定位请求，由能力页挂载后接手（切页、高亮、打开详情）。
 */
export function openCapabilityHit(hit: CapabilityHit): void {
  if (hit.kind === "setting") {
    emitUiEvent(EVENT.UI.OPEN_SETTINGS, { tab: hit.target }).catch((error: unknown) =>
      logger.warn("[search] open settings failed:", error),
    );
    return;
  }
  requestAbilityFocus(hit.kind, hit.target);
}
