import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SwitchTrack } from "../../../shared/ui/Switch";
import { isCardTimeoutCategory } from "../../../entities/chat/cardTimeouts";
import { useCardTimeoutStore } from "../../../stores/cardTimeoutStore";
import { TimeoutHintPopover } from "../../../features/chat/decision-card/TimeoutHintPopover";
import { joinHintLines } from "../../../features/chat/decision-card/timeoutHintText";
import { CARD_TIMEOUT_META } from "./cardTimeoutMeta";
import { useCardUntimed } from "./useCardUntimed";

/**
 * 弱化小开关（用户 12-01 定，设计稿 schedule-card-slim 其他卡片盘点 G）：不铺底、不描边，
 * 小号轨道 + 最弱文字色，不抢主按钮；保存失败时文字转红。
 */
const TOGGLE_BASE_CLASS =
  "ml-auto inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-chat-control text-micro transition-colors disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-line-strong";
const TOGGLE_TEXT_CLASS = {
  failed: "text-chat-status-bad",
  normal: "text-fg-subtle hover:text-fg-secondary",
} as const;

/**
 * 卡片底部的「不自动过期」开关：打开后同类卡片（含这一张）都不再倒计时；
 * 关闭只影响之后的卡片——已告知"不限时"的这一张不会突然开始倒数。
 * 开关上只写「不自动过期」，所管类别写在 `title` 和悬停说明里（卡头标题已说了是哪类卡）。
 */
export function CardTimeoutToggle({
  category,
  expired = false,
}: {
  category: string | undefined;
  /** 卡片已过期：开关只能惠及之后的同类卡片，提示语据此改写。 */
  expired?: boolean;
}) {
  const { t } = useTranslation("chat");
  const untimed = useCardUntimed(category);
  const toggle = useCardTimeoutStore((s) => s.toggle);
  const saving = useCardTimeoutStore((s) => s.saving);
  const [failed, setFailed] = useState(false);
  if (!isCardTimeoutCategory(category)) return null;

  const categoryLabel = t(CARD_TIMEOUT_META[category].labelKey);
  const stateHint = untimed
    ? t("cardTimeout.untimedHint", { category: categoryLabel })
    : expired
      ? t("cardTimeout.expiredHint", { category: categoryLabel })
      : t("cardTimeout.timedHint", { category: categoryLabel });
  // 不自动过期 ≠ 免确认：卡片仍需用户点头，悬浮提示里明确说出来。
  // 浮层末尾带「在设置里调整等待时限」直达（用户 11-17：找不到不限时的设置入口）。
  const hintLines = failed
    ? [t("cardTimeout.saveFailed")]
    : [stateHint, t("cardTimeout.notAutoApproveHint")];

  return (
    <TimeoutHintPopover lines={hintLines}>
      <button
        type="button"
        role="switch"
        aria-checked={untimed}
        data-testid="card-timeout-toggle"
        disabled={saving}
        // 写明类别：只写「不自动过期」会被当成全局开关，其它类卡片照样过期。
        title={t("cardTimeout.onLabel", { category: categoryLabel })}
        aria-description={joinHintLines(hintLines)}
        onClick={() => {
          setFailed(false);
          toggle(category, !untimed).catch(() => setFailed(true));
        }}
        className={`${TOGGLE_BASE_CLASS} ${TOGGLE_TEXT_CLASS[failed ? "failed" : "normal"]}`}
      >
        <SwitchTrack checked={untimed} size="xs" animated />
        <span>{t("cardTimeout.shortLabel")}</span>
      </button>
    </TimeoutHintPopover>
  );
}
