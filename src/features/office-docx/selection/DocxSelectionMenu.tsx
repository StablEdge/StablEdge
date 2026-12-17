/**
 * 跨段选区的右键菜单（设计稿第 2 节）：外壳、条目顺序、快捷键写法沿用通用编辑菜单
 * （ContextMenuShell + EditMenuItem，lucide 图标）。只在选区跨段时接手，段内选区仍由全局编辑菜单处理。
 */
import { useEffect, useState, type RefObject } from "react";
import {
  CheckSquare,
  Clipboard,
  Copy,
  MessageSquarePlus,
  MessageSquareQuote,
  Scissors,
} from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import { logger } from "../../../platform/log";
import {
  EditMenuItem,
  EDIT_MENU_BOUNDARY_PADDING,
  editShortcut,
} from "../../../shared/ui/editMenu";
import {
  CONTEXT_MENU_DIVIDER_CLASS,
  CONTEXT_MENU_MIN_WIDTH_CLASS,
  CONTEXT_MENU_OVERLAY_Z_CLASS,
  ContextMenuShell,
} from "../../../shared/ui/overlay";
import {
  OFFICE_REFERENCE_TO_CHAT_KEY,
  referToChat,
  type OfficeReferenceResult,
} from "../../office-editor/shared/chat-reference/officeChatReference";
import type { DocxModel } from "../model/docxModel";
import {
  buildDocxClipboard,
  copyByCommand,
  type DocxClipboardContext,
} from "./docxSelectionClipboard";
import { splitPastedText } from "./docxSelectionEditTypes";
import { selectAllRange, spansParagraphs } from "./docxSelectionModel";
import type { DocxRange, DocxSelectionController } from "./docxSelectionTypes";
import type { DocxSelectionEdit } from "./useDocxSelectionEdit";

export const DOCX_SELECTION_MENU_TEST_ID = "docx-selection-context-menu";

const SHORTCUT = { CUT: "X", COPY: "C", PASTE: "V", SELECT_ALL: "A" } as const;

interface MenuState {
  x: number;
  y: number;
  range: DocxRange;
  /** 只读、锁住的段落：剪切、粘贴置灰；复制仍可用。 */
  editable: boolean;
}

interface DocxSelectionMenuProps {
  controller: DocxSelectionController;
  scrollRootRef: RefObject<HTMLElement | null>;
  model: DocxModel | null;
  clipboard: DocxClipboardContext;
  edit: DocxSelectionEdit;
  /** 和工具条一致：原始状态视图下没有「新建批注」。 */
  showNewComment: boolean;
  /** 「引用到对话」的结果（已插进输入框 / 已复制），由工具条提示位显示。 */
  onReferenceResult: (result: OfficeReferenceResult | null) => void;
}

export function DocxSelectionMenu(props: DocxSelectionMenuProps) {
  const { controller, scrollRootRef, model, clipboard, edit, showNewComment, onReferenceResult } =
    props;
  const { t } = useTranslation(["editor", "common"]);
  const [menu, setMenu] = useState<MenuState | null>(null);

  useEffect(() => {
    const root = scrollRootRef.current;
    if (!root) return;
    const onContextMenu = (event: MouseEvent) => {
      const range = controller.get();
      if (!range || !spansParagraphs(range)) return;
      // preventDefault 同时告诉全局编辑菜单「已被认领」。
      event.preventDefault();
      event.stopPropagation();
      const editable = edit.canEdit && edit.check() === null;
      setMenu({ x: event.clientX, y: event.clientY, range, editable });
    };
    root.addEventListener("contextmenu", onContextMenu);
    return () => root.removeEventListener("contextmenu", onContextMenu);
  }, [controller, edit, scrollRootRef]);

  // 选区变了（含被别处清掉）就关菜单。
  useEffect(() => controller.subscribe(() => setMenu(null)), [controller]);

  if (!menu || !model) return null;
  const close = () => setMenu(null);
  const copy = () => copyByCommand(buildDocxClipboard(model, menu.range, clipboard));
  // 插不进输入框时退回剪贴板：只写纯文字和引用，不带 HTML（同原「复制为对话引用」）。
  const refer = () => {
    const payload = buildDocxClipboard(model, menu.range, clipboard);
    onReferenceResult(
      referToChat(payload.officeRef, () => copyByCommand({ ...payload, html: "" })),
    );
  };
  const run = (action: () => unknown) => () => {
    close();
    void Promise.resolve()
      .then(action)
      .catch((error: unknown) => {
        logger.warn("[docxSelectionMenu] command failed", { error: String(error) });
      });
  };
  const canPaste = menu.editable && Boolean(navigator.clipboard?.readText);

  return (
    <ContextMenuShell
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      pointerAnchor={{ x: menu.x, y: menu.y }}
      boundaryPadding={EDIT_MENU_BOUNDARY_PADDING}
      className={`${CONTEXT_MENU_OVERLAY_Z_CLASS} ${CONTEXT_MENU_MIN_WIDTH_CLASS}`}
      floatingProps={{ "data-testid": DOCX_SELECTION_MENU_TEST_ID }}
    >
      <EditMenuItem
        icon={Scissors}
        label={t("common:editMenu.cut")}
        shortcut={editShortcut(SHORTCUT.CUT)}
        disabled={!menu.editable}
        onClick={run(() => {
          if (copy()) edit.edit([]);
        })}
      />
      <EditMenuItem
        icon={Copy}
        label={t("common:editMenu.copy")}
        shortcut={editShortcut(SHORTCUT.COPY)}
        onClick={run(copy)}
      />
      <EditMenuItem
        icon={Clipboard}
        label={t("editor:office.docx.select.menu.pastePlain")}
        shortcut={editShortcut(SHORTCUT.PASTE)}
        disabled={!canPaste}
        onClick={run(async () => {
          const text = await navigator.clipboard.readText();
          if (text) edit.edit(splitPastedText(text));
        })}
      />
      <div className={CONTEXT_MENU_DIVIDER_CLASS} />
      <EditMenuItem
        icon={CheckSquare}
        label={t("common:editMenu.selectAll")}
        shortcut={editShortcut(SHORTCUT.SELECT_ALL)}
        onClick={run(() => {
          const all = selectAllRange(model);
          if (all) controller.set(all, { focus: true });
        })}
      />
      <div className={CONTEXT_MENU_DIVIDER_CLASS} />
      <EditMenuItem
        icon={MessageSquareQuote}
        label={t(OFFICE_REFERENCE_TO_CHAT_KEY, { ns: "editor" })}
        shortcut=""
        onClick={run(refer)}
      />
      {showNewComment ? (
        // 批注只能落在一段里：跨段时置灰（设计稿第 2 节）。
        <EditMenuItem
          icon={MessageSquarePlus}
          label={t("editor:office.docx.review.newComment")}
          shortcut=""
          disabled
          onClick={close}
        />
      ) : null}
    </ContextMenuShell>
  );
}
