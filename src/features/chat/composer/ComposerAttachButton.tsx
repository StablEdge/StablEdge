import { useState } from "react";
import { FolderOpen, FileText, ICON_SLOT, SlotIcon } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { DropdownShell } from "../../../shared/ui/overlay";
import {
  CHAT_DROPDOWN_OPTION,
  CHAT_DROPDOWN_OPTION_HOVER,
  CHAT_DROPDOWN_PANEL,
} from "../../../components/Chat/dropdownStyles";
import { COMPOSER_ICON_BUTTON_CLASS } from "./composerClasses";

const TRIGGER_ICON_SIZE = 14;
const OPTION_ICON_SIZE = 14;
const MENU_OFFSET = 6;
const PANEL_CLASS = `min-w-[9rem] ${CHAT_DROPDOWN_PANEL}`;
const OPTION_CLASS = `${CHAT_DROPDOWN_OPTION} ${CHAT_DROPDOWN_OPTION_HOVER}`;

export type ComposerAttachButtonProps = {
  onFilePick: () => void | Promise<void>;
  /** 给了就点击后先向上弹出「文件 / 文件夹」；没给就直接选文件。 */
  onFolderPick?: () => void | Promise<void>;
  /** 按钮在框外上沿时（一行模式）菜单向下弹。 */
  menuBelow?: boolean;
};

/**
 * 输入框左下角的附件入口。系统选择窗一次只能选文件或只能选文件夹（Windows
 * `FOS_PICKFOLDERS` 二选一），所以先让用户在这里挑，再打开对应的系统窗口。
 */
export function ComposerAttachButton({
  onFilePick,
  onFolderPick,
  menuBelow = false,
}: ComposerAttachButtonProps) {
  const { t } = useTranslation("chat");
  const [open, setOpen] = useState(false);
  const label = t("input.attach");

  if (!onFolderPick) {
    return (
      <button
        type="button"
        onClick={() => void onFilePick()}
        className={COMPOSER_ICON_BUTTON_CLASS}
        title={label}
        aria-label={label}
      >
        <SlotIcon slot={ICON_SLOT.COMPOSER_ATTACH} size={TRIGGER_ICON_SIZE} />
      </button>
    );
  }

  const choose = (pick: () => void | Promise<void>) => {
    setOpen(false);
    void pick();
  };

  return (
    <DropdownShell
      within="panel"
      open={open}
      onOpenChange={setOpen}
      placement={menuBelow ? "bottom-start" : "top-start"}
      role="menu"
      offset={MENU_OFFSET}
      className={PANEL_CLASS}
      trigger={({ ref, getReferenceProps }) => (
        <button
          {...getReferenceProps()}
          ref={ref}
          type="button"
          className={COMPOSER_ICON_BUTTON_CLASS}
          title={label}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
        >
          <SlotIcon slot={ICON_SLOT.COMPOSER_ATTACH} size={TRIGGER_ICON_SIZE} />
        </button>
      )}
    >
      <button
        type="button"
        role="menuitem"
        className={OPTION_CLASS}
        onClick={() => choose(onFilePick)}
      >
        <FileText size={OPTION_ICON_SIZE} className="shrink-0" />
        {t("input.attachFile")}
      </button>
      <button
        type="button"
        role="menuitem"
        className={OPTION_CLASS}
        onClick={() => choose(onFolderPick)}
      >
        <FolderOpen size={OPTION_ICON_SIZE} className="shrink-0" />
        {t("input.attachFolder")}
      </button>
    </DropdownShell>
  );
}
