import type { RefObject } from "react";
import { useTranslation } from "react-i18next";
import {
  focusOfficeEditorHome,
  officeEditorOf,
} from "../../../../../features/office-save/officeEditorFocus";
import { EDIT_MENU_BOUNDARY_PADDING, EditMenuItem } from "../../../../../shared/ui/editMenu";
import {
  CONTEXT_MENU_DIVIDER_CLASS,
  CONTEXT_MENU_MIN_WIDTH_CLASS,
  CONTEXT_MENU_OVERLAY_Z_CLASS,
  ContextMenuShell,
} from "../../../../../shared/ui/overlay";
import { usePptxComments } from "../comments/pptxCommentsHook";
import type { PptxHistoryControls } from "../history/usePptxHistory";
import { PPTX_CONTEXT_MENU_TEST_ID, PPTX_MENU_TARGET } from "./pptxContextMenuConstants";
import {
  buildPptxMenuEntries,
  PPTX_MENU_DIVIDER,
  type PptxMenuActions,
} from "./pptxContextMenuEntries";
import type { PptxMenuState } from "./pptxContextMenuTarget";

interface PptxContextMenuProps {
  menu: PptxMenuState | null;
  onClose: () => void;
  /** PPT 编辑区根节点：菜单挂在 body 上，关掉后从这里找到所在的 Office 编辑器，把焦点还给它的落脚点。 */
  rootRef: RefObject<HTMLElement | null>;
  actions: PptxMenuActions;
  history?: PptxHistoryControls;
}

/**
 * PPT 编辑器的右键菜单（对象 / 文字 / 空白 / 缩略图四种），外观与全局编辑菜单一致。
 * 点任何一项都先关菜单、交还焦点，再执行；撤销 / 重做不等结果（它们自己会提示）。
 *
 * 执行放到下一个宏任务：弹层卸载时会在微任务里把焦点还给打开前的元素，同步执行的话，
 * 「新建批注」刚自动聚焦的输入框会被抢回去（Edge 实测）。点击带来的用户激活状态还在，
 * 复制 / 粘贴照样可用；文字菜单的剪切 / 粘贴正好在焦点回到那段文字之后执行。
 */
export function PptxContextMenu({
  menu,
  onClose,
  rootRef,
  actions,
  history,
}: PptxContextMenuProps) {
  const { t } = useTranslation("editor");
  const comments = usePptxComments();
  if (!menu) return null;

  const { target } = menu;
  const entries = buildPptxMenuEntries(target, {
    t,
    actions,
    comments,
    history,
    clipboardReadable: Boolean(navigator.clipboard?.readText),
  });
  const header =
    target.kind === PPTX_MENU_TARGET.OBJECTS && target.count > 1
      ? t("office.pptx.contextMenu.selectedHeader", { count: target.count })
      : null;
  const close = () => {
    onClose();
    // 文字菜单的剪切 / 粘贴要作用于正在打字的那段文字：焦点留在原处。
    // 其余菜单走共用落脚点（和保存、查找条、撤销一致），Ctrl+Z / Ctrl+S 等快捷键继续归编辑器。
    if (target.kind !== PPTX_MENU_TARGET.TEXT) {
      focusOfficeEditorHome(officeEditorOf(rootRef.current));
    }
  };

  return (
    <ContextMenuShell
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      pointerAnchor={{ x: menu.x, y: menu.y }}
      boundaryPadding={EDIT_MENU_BOUNDARY_PADDING}
      className={`${CONTEXT_MENU_OVERLAY_Z_CLASS} ${CONTEXT_MENU_MIN_WIDTH_CLASS}`}
      floatingProps={{ "data-testid": PPTX_CONTEXT_MENU_TEST_ID }}
    >
      {header && (
        <>
          <div className="px-3 py-1 text-caption text-fg-subtle">{header}</div>
          <div className={CONTEXT_MENU_DIVIDER_CLASS} />
        </>
      )}
      {entries.map((entry, index) =>
        entry === PPTX_MENU_DIVIDER ? (
          // 分隔线没有自己的 id，位置就是它的身份。
          <div key={`divider-${index}`} className={CONTEXT_MENU_DIVIDER_CLASS} />
        ) : (
          <EditMenuItem
            key={entry.id}
            icon={entry.icon}
            label={entry.label}
            shortcut={entry.shortcut}
            disabled={entry.disabled}
            onClick={() => {
              close();
              window.setTimeout(entry.run);
            }}
          />
        ),
      )}
    </ContextMenuShell>
  );
}
