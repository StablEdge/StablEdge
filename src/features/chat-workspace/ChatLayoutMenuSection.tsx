import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DEFAULT_FONT_SIZE, useThemeStore, type FontSizeKey } from "../../stores/themeStore";
import { SteppedSlider } from "../../shared/ui/SteppedSlider";
import { CHAT_COLUMN_WIDTH_CUSTOM } from "../../shared/theme/chatLayout";
import {
  FONT_SIZE_STEPS,
  useChatLayoutOptions,
  useFontSizeLabel,
} from "../chat/wide-column/chatLayoutOptions";
import { FontSizeSampleBubble } from "../chat/wide-column/FontSizeSampleBubble";
import { SLIDER_BUBBLE_BOUNDARY_ATTR } from "../../shared/ui/SteppedSlider";
import { SwitchTrack } from "../../shared/ui/Switch";
import { useExpandProcessFolds } from "../chat/turn-fold/useExpandProcessFolds";
import { ChatLayoutChoiceGroup } from "./ChatLayoutChoiceGroup";
import {
  CHAT_LAYOUT_FIELD_CLASS,
  CHAT_LAYOUT_FIELD_LABEL_CLASS,
  CHAT_LAYOUT_SLIDER_VALUE_CLASS,
  LAYOUT_MENU_ROW_CLASS,
  LAYOUT_MENU_SECTION_CLASS,
} from "./layoutMenuStyles";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={CHAT_LAYOUT_FIELD_CLASS}>
      <div className={CHAT_LAYOUT_FIELD_LABEL_CLASS}>{label}</div>
      {children}
    </div>
  );
}

/**
 * 顶部栏布局下拉里的「对话布局」分区：对话区宽度、对话字体、字号、展开所有执行过程。
 * 宽度和字体与设置 › 通用 同源；字号就是全局字号（设置 › 通用 › 字体大小），两边是同一个值。
 */
export function ChatLayoutMenuSection() {
  const { t } = useTranslation("workspace");
  const { t: tSettings } = useTranslation("settings");
  const options = useChatLayoutOptions();
  // 面板宽度按「一排四个等分选项」实测（LAYOUT_MENU_PANEL_WIDTH_PX），这里只放四个固定档。
  // 「自定义」靠拖动对话区两侧手柄或设置页填写进入；处于自定义时四档都不选中，下方标出
  // 「当前为自定义（N px）」并提示点任一档切回，不会看起来像丢了选中状态。
  const widthOptions = options.width.filter((option) => option.value !== CHAT_COLUMN_WIDTH_CUSTOM);
  const fontSizeLabel = useFontSizeLabel();
  const width = useThemeStore((s) => s.chatColumnWidth);
  const customPx = useThemeStore((s) => s.chatColumnCustomWidthPx);
  const fontFamily = useThemeStore((s) => s.chatFontFamily);
  const fontSize = useThemeStore((s) => s.fontSize);
  // 拖动字号滑条时只预览、松手才改全局字号；下方「第 N 档」跟着预览走。
  const [fontSizePreview, setFontSizePreview] = useState<FontSizeKey | null>(null);
  const shownFontSize = fontSizePreview ?? fontSize;
  const actions = useThemeStore.getState();
  const fontSizeTitle = tSettings("general.font.sizeLabel");
  const [expandProcess, setExpandProcess] = useExpandProcessFolds();

  return (
    <div
      role="group"
      aria-label={t("layoutPreset.chatLayoutSection")}
      // 字号预览气泡不超出这一分区（即浮窗内容区），到边缘贴边收进来。
      {...{ [SLIDER_BUBBLE_BOUNDARY_ATTR]: "" }}
    >
      <div className={LAYOUT_MENU_SECTION_CLASS}>{t("layoutPreset.chatLayoutSection")}</div>
      <Field label={tSettings("general.chatColumnWidth.title")}>
        <ChatLayoutChoiceGroup
          label={tSettings("general.chatColumnWidth.title")}
          value={width}
          options={widthOptions}
          onChange={actions.setChatColumnWidth}
        />
        {width === CHAT_COLUMN_WIDTH_CUSTOM && (
          <div
            className={CHAT_LAYOUT_SLIDER_VALUE_CLASS}
            title={tSettings("general.chatColumnWidth.customCurrent", { px: customPx })}
            data-testid="chat-layout-custom-width"
          >
            {tSettings("general.chatColumnWidth.customCurrent", { px: customPx })}
          </div>
        )}
      </Field>
      <Field label={tSettings("general.chatFontFamily.title")}>
        <ChatLayoutChoiceGroup
          label={tSettings("general.chatFontFamily.title")}
          value={fontFamily}
          options={options.fontFamily}
          onChange={actions.setChatFontFamily}
        />
      </Field>
      <Field label={fontSizeTitle}>
        <SteppedSlider
          values={FONT_SIZE_STEPS}
          value={fontSize}
          onChange={actions.setFontSize}
          label={fontSizeTitle}
          valueText={fontSizeLabel}
          nodeLabel={(key) => (key === DEFAULT_FONT_SIZE ? fontSizeLabel.defaultMark : undefined)}
          ends={fontSizeLabel.ends}
          commitOnRelease
          onPreviewChange={setFontSizePreview}
          bubble={(size) => <FontSizeSampleBubble size={size} />}
        />
        <div
          className={CHAT_LAYOUT_SLIDER_VALUE_CLASS}
          aria-hidden="true"
          title={fontSizeLabel(shownFontSize)}
        >
          {fontSizeLabel(shownFontSize)}
        </div>
      </Field>
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={expandProcess}
        className={LAYOUT_MENU_ROW_CLASS}
        onClick={() => setExpandProcess(!expandProcess)}
        data-testid="chat-layout-expand-process"
      >
        <span className="min-w-0 flex-1 truncate">
          {tSettings("general.chat.expandProcess.title")}
        </span>
        <SwitchTrack checked={expandProcess} size="sm" animated />
      </button>
    </div>
  );
}
