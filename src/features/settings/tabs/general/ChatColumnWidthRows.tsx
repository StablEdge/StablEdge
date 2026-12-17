import { useTranslation } from "react-i18next";
import { RotateCcw } from "../../../../shared/ui/icons";
import { useThemeStore } from "../../../../stores/themeStore";
import {
  resetChatColumnWidth,
  setChatColumnCustomWidth,
} from "../../../../stores/chatColumnWidthActions";
import {
  CHAT_COLUMN_CUSTOM_MAX_PX,
  CHAT_COLUMN_CUSTOM_MIN_PX,
} from "../../../../shared/theme/chatLayout";
import { useChatLayoutOptions } from "../../../chat/wide-column/chatLayoutOptions";
import { SettingsControlRow, SettingsSelectRow } from "../../ui/SettingsRows";
import { SETTINGS_GHOST_BUTTON_CLASS, SETTINGS_NUMBER_INPUT_CLASS } from "../../ui/settingsStyles";
import { useNumberDraft } from "../../ui/useNumberDraft";
import { SettingsDescMore } from "../../ui/SettingsLearnMore";

const RESET_ICON_SIZE = 14;

/**
 * 「自定义宽度」：对话区列宽的像素值，与对话区两侧拖动手柄是同一个值
 * （themeStore.chatColumnCustomWidthPx）。填了就切到「自定义」；「恢复默认」与双击手柄相同，
 * 回到默认的自动档。实际列宽仍不超过对话区可用宽度。
 */
function ChatColumnCustomWidthRow() {
  const { t } = useTranslation("settings");
  const customPx = useThemeStore((s) => s.chatColumnCustomWidthPx);
  const title = t("general.chatColumnCustomWidth.title");
  const { draft, change, commit } = useNumberDraft({
    value: customPx,
    min: CHAT_COLUMN_CUSTOM_MIN_PX,
    max: CHAT_COLUMN_CUSTOM_MAX_PX,
    onCommit: setChatColumnCustomWidth,
  });
  const resetLabel = t("general.chatColumnCustomWidth.reset");
  // 12-01：范围只在输入超出时提示（失焦后会夹取回区间）。
  const typed = Number.parseInt(draft, 10);
  const outOfRange =
    !Number.isNaN(typed) &&
    (typed < CHAT_COLUMN_CUSTOM_MIN_PX || typed > CHAT_COLUMN_CUSTOM_MAX_PX);

  return (
    <SettingsControlRow
      title={title}
      description={
        <SettingsDescMore
          text={t("general.chatColumnCustomWidth.desc")}
          title={title}
          detail={t("general.chatColumnCustomWidth.descDetail")}
        />
      }
      hint={
        outOfRange
          ? t("general.chatColumnCustomWidth.range", {
              min: CHAT_COLUMN_CUSTOM_MIN_PX,
              max: CHAT_COLUMN_CUSTOM_MAX_PX,
            })
          : undefined
      }
    >
      {/* 文案长的语种（英、德等）放不下一排时，「恢复默认」换到第二排，输入框宽度不变。 */}
      <div className="flex flex-wrap items-center justify-end gap-x-1.5 gap-y-1">
        <input
          type="number"
          inputMode="numeric"
          aria-label={title}
          min={CHAT_COLUMN_CUSTOM_MIN_PX}
          max={CHAT_COLUMN_CUSTOM_MAX_PX}
          value={draft}
          onChange={(e) => change(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          className={SETTINGS_NUMBER_INPUT_CLASS}
          data-testid="chat-column-custom-width-input"
        />
        <span className="shrink-0 text-caption text-fg-muted" aria-hidden="true">
          {t("general.chatColumnCustomWidth.unit")}
        </span>
        <button
          type="button"
          className={`${SETTINGS_GHOST_BUTTON_CLASS} gap-1 text-caption`}
          onClick={resetChatColumnWidth}
        >
          <RotateCcw size={RESET_ICON_SIZE} aria-hidden />
          {resetLabel}
        </button>
      </div>
    </SettingsControlRow>
  );
}

/**
 * 设置 › 通用 › 对话 里「对话区宽度」的两行：档位下拉（与顶部栏布局下拉的「对话布局」分区
 * 同一份选项，多一个「自定义」）+ 自定义像素值。
 */
export function ChatColumnWidthRows() {
  const { t } = useTranslation("settings");
  const options = useChatLayoutOptions();
  const chatColumnWidth = useThemeStore((s) => s.chatColumnWidth);
  return (
    <>
      <SettingsSelectRow
        title={t("general.chatColumnWidth.title")}
        value={chatColumnWidth}
        options={options.width}
        onChange={useThemeStore.getState().setChatColumnWidth}
      />
      <ChatColumnCustomWidthRow />
    </>
  );
}
