import { useTranslation } from "react-i18next";
import { getFontSizePx, type FontSizeKey } from "../../../stores/themeStore";
import { fontSizeStepNumber } from "./chatLayoutOptions";

/**
 * 字号滑条预览气泡的内容：示例文字按目标档的字号渲染，旁边小字写「第 N 档」。
 * 示例文字的字号是预览样本（就是要显示那一档的真实大小），按档位 px 写内联 style，
 * 不属于 UI 文案字号；「第 N 档」仍用语义字号 token。
 */
export function FontSizeSampleBubble({ size }: { size: FontSizeKey }) {
  const { t } = useTranslation("settings");
  return (
    <>
      <span data-font-size-sample={size} style={{ fontSize: getFontSizePx(size), lineHeight: 1.3 }}>
        {t("general.font.sizeSample")}
      </span>
      <span className="text-micro text-fg-muted">
        {t("general.font.sizeStep", { n: fontSizeStepNumber(size) })}
      </span>
    </>
  );
}
