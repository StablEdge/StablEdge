/**
 * 四种右键菜单各有哪些项（界面稿 uiux-1118/pptx-contextmenu/，用户 11-19 定版）。
 *
 * 只放 PPT 现在能做的事：删除、叠放次序、幻灯片增删没有写盘操作，放 0.4.6。
 * 只读（批注 controller 的 editing 为 null）时不出「新建批注」类的项；写盘中置灰。
 */
import type { ComponentType } from "react";
import {
  Check,
  CheckSquare,
  Clipboard,
  Copy,
  MessageSquare,
  MessageSquarePlus,
  MessageSquareQuote,
  MessagesSquare,
  Quote,
  Redo2,
  Scissors,
  SquareDashed,
  Undo2,
  X,
} from "../../../../../shared/ui/icons";
import type { TFunction } from "i18next";
import { logger } from "../../../../../platform/log";
import {
  editMenuAvailability,
  editShortcut,
  runEditCommand,
  type EditCommand,
  type EditTarget,
} from "../../../../../shared/ui/editMenu";
import { OFFICE_REFERENCE_TO_CHAT_KEY } from "../../../../../features/office-editor/shared/chat-reference/officeChatReference";
import { PPTX_COMMENT_SCOPE } from "../comments/pptxCommentConstants";
import type { PptxCommentsController } from "../comments/usePptxCommentsController";
import type { PptxHistoryControls } from "../history/usePptxHistory";
import {
  PPTX_MENU_ESCAPE_LABEL,
  PPTX_MENU_SHORTCUT_KEY,
  PPTX_MENU_TARGET,
} from "./pptxContextMenuConstants";
import type { PptxMenuTarget } from "./pptxContextMenuTarget";

export interface PptxMenuItemEntry {
  id: string;
  icon: ComponentType<{ size?: number }>;
  label: string;
  shortcut: string;
  disabled: boolean;
  run: () => void;
}

// as const：放进没标类型的数组字面量里也不会被拓宽成 string。
export const PPTX_MENU_DIVIDER = "divider" as const;
export type PptxMenuEntry = PptxMenuItemEntry | typeof PPTX_MENU_DIVIDER;

/** 编辑器提供的动作：都作用于「当前页 + 当前选区」，右键时已经按定版规则改好。 */
export interface PptxMenuActions {
  /**
   * 复制成对话引用。不传 shapeId 时和 Ctrl+C 一样：选了对象引用对象，否则引用整页；
   * 传了就只引用这个对象（文字菜单的「把这个文本框复制为对话引用」）。
   */
  copyReference: (shapeId?: string) => void;
  /** 同一份引用直接插进当前对话的输入框（「引用到对话」）；参数同 `copyReference`。 */
  referToChat: (shapeId?: string) => void;
  selectAll: () => void;
  clearSelection: () => void;
}

export interface PptxMenuDeps {
  t: TFunction;
  actions: PptxMenuActions;
  comments: PptxCommentsController | null;
  history?: PptxHistoryControls;
  clipboardReadable: boolean;
}

const EDIT_COMMANDS: ReadonlyArray<{
  command: EditCommand;
  icon: ComponentType<{ size?: number }>;
  key: string;
}> = [
  { command: "cut", icon: Scissors, key: "X" },
  { command: "copy", icon: Copy, key: "C" },
  { command: "paste", icon: Clipboard, key: "V" },
  { command: "selectAll", icon: CheckSquare, key: "A" },
];

function entry(
  id: string,
  icon: ComponentType<{ size?: number }>,
  label: string,
  run: () => void,
  options: { shortcut?: string; disabled?: boolean } = {},
): PptxMenuItemEntry {
  return {
    id,
    icon,
    label,
    run,
    shortcut: options.shortcut ?? "",
    disabled: Boolean(options.disabled),
  };
}

/** 文字菜单前四项：和全局编辑菜单同一套文案、快捷键和执行逻辑。 */
function editEntries(t: TFunction, edit: EditTarget, clipboardReadable: boolean): PptxMenuEntry[] {
  const available = editMenuAvailability(edit, clipboardReadable);
  const items: PptxMenuEntry[] = EDIT_COMMANDS.map(({ command, icon, key }) =>
    entry(
      command,
      icon,
      t(`editMenu.${command}`, { ns: "common" }),
      () => {
        void runEditCommand(edit, command).catch((error: unknown) => {
          logger.warn("[pptxContextMenu] edit command failed", { command, error: String(error) });
        });
      },
      { shortcut: editShortcut(key), disabled: !available[command] },
    ),
  );
  // 和全局编辑菜单一样，「全选」前面隔一条线。
  items.splice(items.length - 1, 0, PPTX_MENU_DIVIDER);
  return items;
}

/** 「引用到对话」：紧挨在对应的复制引用项下面，四种菜单共用一个文案。 */
function referEntry({ t, actions }: PptxMenuDeps, id: string, shapeId?: string): PptxMenuItemEntry {
  return entry(id, MessageSquareQuote, t(OFFICE_REFERENCE_TO_CHAT_KEY), () =>
    actions.referToChat(shapeId),
  );
}

/** 新建批注；只读时没有这一项。 */
function commentEntry(
  deps: PptxMenuDeps,
  id: string,
  label: string,
  target: { slideIndex?: number; shapeId: string | null },
): PptxMenuEntry[] {
  const editing = deps.comments?.editing;
  if (!deps.comments || !editing) return [];
  const { startComposing } = deps.comments;
  return [
    entry(id, MessageSquarePlus, label, () => startComposing(target), { disabled: editing.busy }),
  ];
}

function historyEntries({ t, history }: PptxMenuDeps): PptxMenuEntry[] {
  if (!history) return [];
  const blocked = history.busy;
  return [
    PPTX_MENU_DIVIDER,
    entry("undo", Undo2, t("office.pptx.contextMenu.undo"), () => void history.undo(), {
      shortcut: editShortcut(PPTX_MENU_SHORTCUT_KEY.UNDO),
      disabled: !history.canUndo || blocked,
    }),
    entry("redo", Redo2, t("office.pptx.contextMenu.redo"), () => void history.redo(), {
      shortcut: editShortcut(PPTX_MENU_SHORTCUT_KEY.REDO),
      disabled: !history.canRedo || blocked,
    }),
  ];
}

function selectAllEntry({ t, actions }: PptxMenuDeps): PptxMenuItemEntry {
  return entry(
    "selectObjects",
    SquareDashed,
    t("office.pptx.contextMenu.selectAll"),
    actions.selectAll,
    {
      shortcut: editShortcut(PPTX_MENU_SHORTCUT_KEY.SELECT_ALL),
    },
  );
}

function blankEntries(deps: PptxMenuDeps): PptxMenuEntry[] {
  const { t, actions, comments } = deps;
  const toggle: PptxMenuEntry[] = comments
    ? [
        PPTX_MENU_DIVIDER,
        entry(
          "showComments",
          comments.visible ? Check : MessageSquare,
          t("office.pptx.comments.show"),
          () => comments.setVisible(!comments.visible),
        ),
      ]
    : [];
  return [
    entry(
      "copySlide",
      Quote,
      t("office.pptx.contextMenu.copySlide"),
      () => actions.copyReference(),
      {
        shortcut: editShortcut(PPTX_MENU_SHORTCUT_KEY.COPY),
      },
    ),
    referEntry(deps, "referSlide"),
    ...commentEntry(deps, "newComment", t("office.pptx.comments.new"), { shapeId: null }),
    selectAllEntry(deps),
    ...historyEntries(deps),
    ...toggle,
  ];
}

function thumbEntries(deps: PptxMenuDeps, slideIndex: number): PptxMenuEntry[] {
  const { t, actions, comments } = deps;
  const threads = comments?.threadsBySlide[slideIndex] ?? [];
  const first = threads[0];
  const view: PptxMenuEntry[] =
    comments && first
      ? [
          entry(
            "viewComments",
            MessagesSquare,
            t("office.pptx.contextMenu.viewSlideComments", { count: threads.length }),
            () => {
              comments.setVisible(true);
              comments.setScope(PPTX_COMMENT_SCOPE.SLIDE);
              comments.selectThread(first);
            },
          ),
        ]
      : [];
  return [
    entry("copyThumb", Quote, t("office.pptx.contextMenu.copyThisSlide"), () =>
      actions.copyReference(),
    ),
    referEntry(deps, "referThumb"),
    ...commentEntry(deps, "commentSlide", t("office.pptx.contextMenu.commentSlide"), {
      slideIndex,
      shapeId: null,
    }),
    ...view,
  ];
}

export function buildPptxMenuEntries(target: PptxMenuTarget, deps: PptxMenuDeps): PptxMenuEntry[] {
  const { t, actions } = deps;
  switch (target.kind) {
    case PPTX_MENU_TARGET.OBJECTS:
      return [
        entry(
          "copyObjects",
          Quote,
          t("office.pptx.contextMenu.copyObjects"),
          () => actions.copyReference(),
          {
            shortcut: editShortcut(PPTX_MENU_SHORTCUT_KEY.COPY),
          },
        ),
        referEntry(deps, "referObjects"),
        ...commentEntry(deps, "newComment", t("office.pptx.comments.new"), {
          shapeId: target.shapeId,
        }),
        PPTX_MENU_DIVIDER,
        selectAllEntry(deps),
        entry(
          "clearSelection",
          X,
          t("office.pptx.contextMenu.clearSelection"),
          actions.clearSelection,
          {
            shortcut: PPTX_MENU_ESCAPE_LABEL,
          },
        ),
      ];
    case PPTX_MENU_TARGET.TEXT:
      return [
        ...editEntries(t, target.edit, deps.clipboardReadable),
        PPTX_MENU_DIVIDER,
        entry("copyTextBox", Quote, t("office.pptx.contextMenu.copyTextBox"), () =>
          actions.copyReference(target.shapeId ?? undefined),
        ),
        referEntry(deps, "referTextBox", target.shapeId ?? undefined),
        ...commentEntry(deps, "newComment", t("office.pptx.comments.new"), {
          shapeId: target.shapeId,
        }),
      ];
    case PPTX_MENU_TARGET.BLANK:
      return blankEntries(deps);
    case PPTX_MENU_TARGET.THUMB:
      return thumbEntries(deps, target.slideIndex);
  }
}
