import { Eye } from "../../../shared/ui/icons";
import { useRef, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  PEEK_DOCK_RATIO_MAX,
  PEEK_DOCK_RATIO_MIN,
  PEEK_DOCK_RATIO_STEP,
  PEEK_DOCK_SIDE,
  type PeekDockSettings,
  type PeekDockSide,
} from "../../chat-peek/peekDockPrefs";
import {
  LAYOUT_EDITOR_ICON_BUTTON_CLASS,
  LAYOUT_EDITOR_ICON_SIZE,
  LAYOUT_KIND_DOT_CLASS,
  LAYOUT_PEEK_SLIDER_CLASS,
  LAYOUT_SEGMENT_BUTTON_CLASS,
  LAYOUT_SEGMENT_CLASS,
  LAYOUT_SEGMENT_OFF_CLASS,
  LAYOUT_SEGMENT_ON_CLASS,
  PERCENT_SCALE,
} from "./constants";
import { LAYOUT_PEEK_ATTR } from "./PeekDockPreview";

const SIDE_LABEL_KEY: Record<PeekDockSide, string> = {
  [PEEK_DOCK_SIDE.LEFT]: "layoutEditor.peekSideLeft",
  [PEEK_DOCK_SIDE.RIGHT]: "layoutEditor.peekSideRight",
};

export interface PeekDockSettingsBarProps {
  settings: PeekDockSettings;
  previewing: boolean;
  /** 不能预览的原因（编辑器已显示 / 没有对话区）；null 表示可以预览。 */
  disabledReason: string | null;
  onSideChange: (side: PeekDockSide) => void;
  onBeginResize: () => void;
  onRatioChange: (ratio: number) => void;
  onTogglePreview: () => void;
  /** 调设置时顺手把预览打开，所见即所得。 */
  onShowPreview: () => void;
}

/** 编辑页底栏中间：临时编辑器从哪侧滑入、多宽，以及在画布上预览。 */
export function PeekDockSettingsBar({
  settings,
  previewing,
  disabledReason,
  onSideChange,
  onBeginResize,
  onRatioChange,
  onTogglePreview,
  onShowPreview,
}: PeekDockSettingsBarProps) {
  const { t } = useTranslation("workspace");
  const draggingRef = useRef(false);
  const percent = Math.round(settings.ratio * PERCENT_SCALE);

  const onSlider = (event: ChangeEvent<HTMLInputElement>) => {
    // 键盘每按一次算一步撤销；指针拖动整段只算一步（按下时已记过）。
    if (!draggingRef.current) onBeginResize();
    onRatioChange(Number(event.target.value) / PERCENT_SCALE);
    onShowPreview();
  };

  return (
    <div
      {...{ [LAYOUT_PEEK_ATTR]: "" }}
      className="flex shrink-0 items-center gap-2 text-caption text-fg-secondary"
    >
      <span aria-hidden="true" className={LAYOUT_KIND_DOT_CLASS} />
      <span className="shrink-0">{t("layoutEditor.peekLabel")}</span>
      <div
        className={LAYOUT_SEGMENT_CLASS}
        role="radiogroup"
        aria-label={t("layoutEditor.peekSide")}
      >
        {Object.values(PEEK_DOCK_SIDE).map((side) => {
          const on = settings.side === side;
          return (
            <button
              key={side}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => {
                onSideChange(side);
                onShowPreview();
              }}
              className={`${LAYOUT_SEGMENT_BUTTON_CLASS} ${on ? LAYOUT_SEGMENT_ON_CLASS : LAYOUT_SEGMENT_OFF_CLASS}`}
            >
              {t(SIDE_LABEL_KEY[side])}
            </button>
          );
        })}
      </div>
      <label className="flex shrink-0 items-center gap-2">
        {t("layoutEditor.peekWidth")}
        <input
          type="range"
          min={PEEK_DOCK_RATIO_MIN * PERCENT_SCALE}
          max={PEEK_DOCK_RATIO_MAX * PERCENT_SCALE}
          step={PEEK_DOCK_RATIO_STEP * PERCENT_SCALE}
          value={percent}
          onPointerDown={() => {
            draggingRef.current = true;
            onBeginResize();
          }}
          onPointerUp={() => {
            draggingRef.current = false;
          }}
          onChange={onSlider}
          className={LAYOUT_PEEK_SLIDER_CLASS}
        />
        <span className="w-9 tabular-nums text-fg">{t("layoutEditor.percent", { percent })}</span>
      </label>
      <button
        type="button"
        aria-pressed={previewing}
        // 不用 disabled：禁用的按钮不出 title 提示，用户就不知道为什么点不了。
        aria-disabled={disabledReason !== null}
        onClick={() => {
          if (disabledReason === null) onTogglePreview();
        }}
        aria-label={t("layoutEditor.peekPreview")}
        title={disabledReason ?? t("layoutEditor.peekPreview")}
        className={`${LAYOUT_EDITOR_ICON_BUTTON_CLASS} ${previewing ? LAYOUT_SEGMENT_ON_CLASS : ""} ${
          disabledReason === null ? "" : "cursor-not-allowed opacity-40"
        }`}
      >
        <Eye size={LAYOUT_EDITOR_ICON_SIZE} />
      </button>
    </div>
  );
}
