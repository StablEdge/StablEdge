/**
 * 新建 / 编辑侧栏分组：名称、图标、图标颜色。
 *
 * 拖拽「对话 A → 对话 B」只会预填两条种子对话，是否真的建组、叫什么、用什么
 * 图标仍在这里由用户确认。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import type { SidebarFolderEditorState } from "../../../features/chat/sidebarFolders/useSidebarFolders";
import {
  DEFAULT_SIDEBAR_FOLDER_COLOR,
  DEFAULT_SIDEBAR_FOLDER_ICON,
  SIDEBAR_FOLDER_COLORS,
  SIDEBAR_FOLDER_ICONS,
  folderColorClass,
  folderIcon,
  type SidebarFolderColorKey,
  type SidebarFolderIconKey,
} from "../../../features/chat/sidebarFolders/sidebarFolderAppearance";
import { SIDEBAR_FOLDER_NAME_MAX_LENGTH } from "../../../features/chat/sidebarFolders/sidebarFolderStore";
import { PAGE_PRIMARY_BUTTON_CLASS } from "../../../shared/ui/pageHeaderStyles";
import { useHoldSidebarFloating } from "../../../stores/sidebarFloatingStore";

const NAME_INPUT_CLASS =
  "w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-body text-fg outline-none focus:border-brand";

const ICON_OPTION_CLASS =
  "flex h-8 w-8 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg";

const ICON_OPTION_SELECTED_CLASS = "bg-chat-selected text-chat-selected-fg";

const COLOR_OPTION_CLASS =
  "flex h-7 w-7 items-center justify-center rounded-full border border-line transition-colors hover:bg-surface-hover";
const COLOR_OPTION_SELECTED_CLASS = "ring-2 ring-brand";

export function SidebarFolderModal({
  editor,
  onSave,
  onClose,
}: {
  editor: SidebarFolderEditorState;
  onSave: (name: string, icon: SidebarFolderIconKey, color: SidebarFolderColorKey) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("workspace");
  // 模态 portal 在悬浮抽屉卡片之外，打字时系统隐藏指针也会让卡片收到 pointerleave；
  // 不锁住的话抽屉 160ms 后收起，连同挂在抽屉里的本模态一起卸掉。
  useHoldSidebarFloating(true);
  const [name, setName] = useState(editor.name);
  const [icon, setIcon] = useState<SidebarFolderIconKey>(
    editor.icon ?? DEFAULT_SIDEBAR_FOLDER_ICON,
  );
  const [color, setColor] = useState<SidebarFolderColorKey>(
    editor.color ?? DEFAULT_SIDEBAR_FOLDER_COLOR,
  );
  const editing = editor.folderId !== null;
  const canSave = name.trim().length > 0;

  return (
    <AppModal variant="compact" onClose={onClose}>
      <AppModalHeader
        title={t(editing ? "sidebar.folderModal.editTitle" : "sidebar.folderModal.createTitle")}
        description={
          editor.seedLabels.length > 0
            ? t("sidebar.folderModal.seedHint", { names: editor.seedLabels.join(" / ") })
            : undefined
        }
        closeLabel={t("sidebar.closeAria")}
      />
      <AppModalBody>
        <div className="flex flex-col gap-4">
          <label className="flex flex-col gap-1.5">
            <span className="text-caption font-medium text-fg">
              {t("sidebar.folderModal.name")}
            </span>
            <input
              autoFocus
              value={name}
              maxLength={SIDEBAR_FOLDER_NAME_MAX_LENGTH}
              placeholder={t("sidebar.folderNamePlaceholder")}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && canSave) {
                  event.preventDefault();
                  onSave(name.trim(), icon, color);
                }
              }}
              className={NAME_INPUT_CLASS}
            />
          </label>

          <div className="flex flex-col gap-1.5">
            <span className="text-caption font-medium text-fg">
              {t("sidebar.folderModal.icon")}
            </span>
            <div className="flex flex-wrap gap-1">
              {(Object.keys(SIDEBAR_FOLDER_ICONS) as SidebarFolderIconKey[]).map((key) => {
                const Icon = SIDEBAR_FOLDER_ICONS[key];
                return (
                  <button
                    key={key}
                    type="button"
                    aria-label={key}
                    aria-pressed={icon === key}
                    title={key}
                    onClick={() => setIcon(key)}
                    className={`${ICON_OPTION_CLASS} ${icon === key ? ICON_OPTION_SELECTED_CLASS : ""}`}
                  >
                    <Icon size={15} />
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-caption font-medium text-fg">
              {t("sidebar.folderModal.color")}
            </span>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(SIDEBAR_FOLDER_COLORS) as SidebarFolderColorKey[]).map((key) => {
                const Icon = folderIcon(icon);
                return (
                  <button
                    key={key}
                    type="button"
                    aria-label={key}
                    aria-pressed={color === key}
                    title={key}
                    onClick={() => setColor(key)}
                    className={`${COLOR_OPTION_CLASS} ${color === key ? COLOR_OPTION_SELECTED_CLASS : ""} ${folderColorClass(key)}`}
                  >
                    <Icon size={13} />
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </AppModalBody>
      <AppModalFooter>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg px-3 py-1.5 text-caption font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {t("sidebar.folderModal.cancel")}
        </button>
        <button
          type="button"
          disabled={!canSave}
          onClick={() => onSave(name.trim(), icon, color)}
          className={PAGE_PRIMARY_BUTTON_CLASS}
        >
          {t("sidebar.folderModal.save")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
