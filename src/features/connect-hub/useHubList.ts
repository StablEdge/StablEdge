import { useTranslation } from "react-i18next";
import { formatNameList } from "../../shared/format/listFormat";

/** 列举能力名、仓库名时按界面语言连成一串：中文顿号、英文逗号（U-17）。 */
export function useHubList(): (items: readonly string[]) => string {
  const { i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  return (items) => formatNameList(items, locale);
}
