import { Plus } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { EDITOR_TAB_BAR_ICON_BUTTON_CLASS } from "../../shared/ui/workspacePaneStyles";

interface NewTabMenuProps {
  /** 新建一个空白网页标签。 */
  onNewWebpage: () => void;
}

/** 编辑器标签栏右侧「+」只新建网页；终端入口已迁至独立终端工作区。 */
export function NewTabMenu({ onNewWebpage }: NewTabMenuProps) {
  const { t } = useTranslation("editor");
  return (
    <button
      type="button"
      onClick={onNewWebpage}
      className={EDITOR_TAB_BAR_ICON_BUTTON_CLASS}
      title={t("browser.newWebpage")}
      aria-label={t("browser.newWebpage")}
    >
      <Plus size={15} />
    </button>
  );
}
