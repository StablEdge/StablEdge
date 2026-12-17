import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Layers } from "../../shared/ui/icons";
import {
  ARTIFACT_ENTRY_BUMP_CLASS,
  ARTIFACT_ENTRY_CLASS,
  ARTIFACT_ENTRY_HIDDEN_CLASS,
  ARTIFACT_ENTRY_ICON_SIZE,
  ARTIFACT_ENTRY_PRESSED_CLASS,
  ARTIFACT_ENTRY_TIP_CLASS,
  ARTIFACT_ENTRY_UNREAD_CLASS,
} from "./drawerConstants";
import { useRiseCounter } from "./useRiseCounter";

export interface ArtifactEntryProps {
  /** 窗口展开且入口栏不常驻：入口让位隐藏。 */
  hidden: boolean;
  /** 窗口正开着产物面板：按下态，再点一次收起。 */
  pressed: boolean;
  /**
   * 有没看过的产物、「入口角标」开着且窗口没在显示产物：图标变蓝并亮呼吸圆点；
   * 亮着时每来一件新产物轻跳一次。
   */
  unread: boolean;
  /** 没看过的产物数：圆点亮着时它变多就轻跳。 */
  unseenCount: number;
  /** 两种提醒都关掉时每来一件新产物加一，入口摇一下。 */
  attentionTick: number;
  controlsId: string;
  onToggle: () => void;
}

/** 一级入口栏里的「产物」：平时只是一枚淡图标，悬停出底色和提示。 */
export function ArtifactEntry({
  hidden,
  pressed,
  unread,
  unseenCount,
  attentionTick,
  controlsId,
  onToggle,
}: ArtifactEntryProps) {
  const { t } = useTranslation("artifacts");
  // 切换对话会重新挂载入口；只对挂载之后新来的产物摇，不把旧的计数当成新提醒。
  const [mountTick] = useState(attentionTick);
  // 只在来了新产物且圆点亮着（含随之亮起）时跳；窗口收起让圆点重新露出不算新提醒。
  const dotRises = useRiseCounter(unseenCount, { active: unread });
  const bumps = attentionTick - mountTick + dotRises;
  const label = t("button.label");
  const tone = hidden
    ? ARTIFACT_ENTRY_HIDDEN_CLASS
    : pressed
      ? ARTIFACT_ENTRY_PRESSED_CLASS
      : unread
        ? ARTIFACT_ENTRY_UNREAD_CLASS
        : "";

  return (
    <button
      type="button"
      onClick={onToggle}
      className={`${ARTIFACT_ENTRY_CLASS} ${tone}`}
      aria-label={label}
      aria-pressed={pressed}
      aria-expanded={pressed}
      aria-controls={controlsId}
      tabIndex={hidden ? -1 : 0}
      data-testid="artifact-entry"
    >
      <span
        key={bumps}
        className={bumps !== 0 ? `${ARTIFACT_ENTRY_BUMP_CLASS} grid` : "grid"}
        data-testid="artifact-entry-icon"
      >
        <Layers size={ARTIFACT_ENTRY_ICON_SIZE} />
      </span>
      {unread ? <span className="sd-artifact-entry-dot" aria-hidden="true" /> : null}
      <span className={ARTIFACT_ENTRY_TIP_CLASS} aria-hidden="true">
        {label}
      </span>
    </button>
  );
}
