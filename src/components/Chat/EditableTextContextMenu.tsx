import { useCallback, useEffect, useState } from "react";
import type { RefObject } from "react";
import { CheckSquare, Clipboard, Copy, Redo2, Scissors, Undo2 } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  CONTEXT_MENU_DIVIDER_CLASS,
  CONTEXT_MENU_MIN_WIDTH_CLASS,
  ContextMenuShell,
} from "../../shared/ui/overlay";
import {
  EditMenuItem,
  EDIT_MENU_BOUNDARY_PADDING,
  editShortcut,
  redoShortcut,
} from "../../shared/ui/editMenu";
import type { PasteEventLike } from "../../features/chat/composer/composerPaste";
import {
  installAppClipboardMirror,
  readClipboardAsPasteEvent,
} from "../../features/chat/composer/menuPaste";
import { insertPastedText } from "../../features/chat/composer/pasteText";
import { recentDraftsFor, type RecentDrafts } from "../../features/chat/draft/draftLoss";
import { RecentDraftsSubmenu } from "../../features/chat/draft/RecentDraftsSubmenu";

interface EditableMenuState {
  x: number;
  y: number;
  target: HTMLDivElement;
  range: Range | null;
  hasSelection: boolean;
  /** 主输入框登记过的「最近草稿」（Q-286-11）；气泡编辑、排队编辑器为 null，不显示这一项。 */
  drafts: RecentDrafts | null;
}

function selectionRangeWithin(target: HTMLElement): Range | null {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  return target.contains(range.commonAncestorContainer) ? range.cloneRange() : null;
}

function restoreSelection(menu: EditableMenuState): void {
  menu.target.focus();
  if (!menu.range || !menu.target.contains(menu.range.commonAncestorContainer)) return;
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(menu.range);
}

function notifyInput(target: HTMLElement, inputType: string): void {
  target.dispatchEvent(new InputEvent("input", { bubbles: true, inputType }));
}

function command(menu: EditableMenuState, name: string, inputType?: string): void {
  restoreSelection(menu);
  if (document.execCommand(name) && inputType) notifyInput(menu.target, inputType);
}

export function useEditableTextContextMenu({
  editableRef,
  onMutate,
  disabled = false,
  onPaste,
}: {
  editableRef: RefObject<HTMLDivElement | null>;
  onMutate?: () => void;
  disabled?: boolean;
  /**
   * 与 Ctrl+V 同一个粘贴处理函数。传了就读完整剪贴板（文件 / 图片 / 应用内格式）交给它，
   * 否则只插纯文本——右键粘贴和 Ctrl+V 结果不一致就是缺了这一项。
   */
  onPaste?: (event: PasteEventLike) => void;
}) {
  const { t } = useTranslation("chat");
  const [menu, setMenu] = useState<EditableMenuState | null>(null);

  useEffect(() => {
    if (onPaste) installAppClipboardMirror();
  }, [onPaste]);

  const close = useCallback(() => setMenu(null), []);

  const onContextMenu = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (disabled || event.currentTarget !== editableRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      const range = selectionRangeWithin(event.currentTarget);
      setMenu({
        x: event.clientX,
        y: event.clientY,
        target: event.currentTarget,
        range,
        hasSelection: Boolean(range),
        drafts: recentDraftsFor(event.currentTarget),
      });
    },
    [disabled, editableRef],
  );

  const run = useCallback(
    (action: (active: EditableMenuState) => void | Promise<void>) => () => {
      const active = menu;
      close();
      if (!active) return;
      void Promise.resolve(action(active))
        .catch(() => undefined)
        .finally(() => onMutate?.());
    },
    [close, menu, onMutate],
  );

  const menuElement = menu ? (
    <ContextMenuShell
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      pointerAnchor={{ x: menu.x, y: menu.y }}
      boundaryPadding={EDIT_MENU_BOUNDARY_PADDING}
      className={`z-[10002] ${CONTEXT_MENU_MIN_WIDTH_CLASS}`}
      floatingProps={{ "data-testid": "editable-text-context-menu" }}
    >
      <EditMenuItem
        icon={Undo2}
        label={t("editorMenu.undo")}
        shortcut={editShortcut("Z")}
        onClick={run((active) => command(active, "undo", "historyUndo"))}
      />
      <EditMenuItem
        icon={Redo2}
        label={t("editorMenu.redo")}
        shortcut={redoShortcut()}
        onClick={run((active) => command(active, "redo", "historyRedo"))}
      />
      <div className={CONTEXT_MENU_DIVIDER_CLASS} />
      <EditMenuItem
        icon={Scissors}
        label={t("editorMenu.cut")}
        shortcut={editShortcut("X")}
        disabled={!menu.hasSelection}
        onClick={run((active) => command(active, "cut", "deleteByCut"))}
      />
      <EditMenuItem
        icon={Copy}
        label={t("editorMenu.copy")}
        shortcut={editShortcut("C")}
        disabled={!menu.hasSelection}
        onClick={run((active) => command(active, "copy"))}
      />
      <EditMenuItem
        icon={Clipboard}
        label={t("editorMenu.paste")}
        shortcut={editShortcut("V")}
        disabled={!navigator.clipboard?.readText}
        onClick={run(async (active) => {
          if (onPaste) {
            const event = await readClipboardAsPasteEvent();
            restoreSelection(active);
            onPaste(event);
            return;
          }
          const text = await navigator.clipboard.readText();
          if (!text) return;
          restoreSelection(active);
          if (insertPastedText(active.target, text) !== "none") {
            notifyInput(active.target, "insertFromPaste");
          }
        })}
      />
      <div className={CONTEXT_MENU_DIVIDER_CLASS} />
      <EditMenuItem
        icon={CheckSquare}
        label={t("editorMenu.selectAll")}
        shortcut={editShortcut("A")}
        onClick={run((active) => {
          active.target.focus();
          const range = document.createRange();
          range.selectNodeContents(active.target);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
        })}
      />
      {menu.drafts ? (
        <>
          <div className={CONTEXT_MENU_DIVIDER_CLASS} />
          <RecentDraftsSubmenu
            drafts={menu.drafts}
            onPick={(version) => run(() => menu.drafts?.restore(version))()}
          />
        </>
      ) : null}
    </ContextMenuShell>
  ) : null;

  return { onContextMenu, menuElement };
}
