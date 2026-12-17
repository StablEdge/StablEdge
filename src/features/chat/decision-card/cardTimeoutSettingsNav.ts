/**
 * 卡片上的「在设置里调整等待时限」直达：倒计时短标和「设为不自动过期」开关的悬停浮层都用它。
 *
 * 用户 11-17 反馈「原来设置里可以设置不限时的穿梭机消失了？！」——入口其实还在，只是秒数和逐类开关
 * 分在两页、不好找；卡片上给一个直达，免得用户去翻。目标页见 `CARD_TIMEOUT_SETTINGS_TAB`。
 */
import { emitUiEvent } from "../../../platform/emit";
import { EVENT } from "../../../platform/events";
import { logger } from "../../../platform/log";
import { CARD_TIMEOUT_SETTINGS_TAB } from "./constants";

export function openCardTimeoutSettings(): void {
  emitUiEvent(EVENT.UI.OPEN_SETTINGS, { tab: CARD_TIMEOUT_SETTINGS_TAB }).catch((error: unknown) =>
    logger.warn("[decision-card] open card timeout settings failed", error),
  );
}
