import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, X } from "../../../shared/ui/icons";
import { useHoldSidebarFloating } from "../../../stores/sidebarFloatingStore";

const RENAME_ICON_SIZE = 13;

interface DrawerRenameFormProps {
  title: string;
  /** 提交非空且与原名不同的新名字。 */
  onRename: (next: string) => void;
  /** 提交或取消后退出编辑态。 */
  onDone: () => void;
}

/** 抽屉头的行内重命名表单（项目抽屉）。 */
export function DrawerRenameForm({ title, onRename, onDone }: DrawerRenameFormProps) {
  const { t } = useTranslation("workspace");
  const [draft, setDraft] = useState(title);
  // 悬浮抽屉里重命名时鼠标一移出抽屉就会收起并卸掉整个列表，输入框跟着消失。
  useHoldSidebarFloating(true);

  useEffect(() => {
    setDraft(title);
  }, [title]);

  const commitRename = () => {
    const next = draft.trim();
    onDone();
    if (next && next !== title) onRename(next);
  };

  return (
    <form
      className="flex items-center gap-1 px-2 py-1"
      onSubmit={(e) => {
        e.preventDefault();
        commitRename();
      }}
    >
      <input
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commitRename}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onDone();
          }
        }}
        className="min-w-0 flex-1 rounded-md bg-surface px-2 py-1 text-caption text-sidebar outline-none ring-1 ring-focus"
      />
      <button
        type="submit"
        className="shrink-0 p-1 rounded-md text-sidebar hover:text-sidebar-hover hover:bg-success-soft transition-colors"
        title={t("sidebar.renameSave")}
        onMouseDown={(e) => e.preventDefault()}
      >
        <Check size={RENAME_ICON_SIZE} />
      </button>
      <button
        type="button"
        className="shrink-0 p-1 rounded-md text-sidebar hover:text-sidebar-hover hover:bg-surface-hover transition-colors"
        title={t("sidebar.renameCancel")}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onDone}
      >
        <X size={RENAME_ICON_SIZE} />
      </button>
    </form>
  );
}
