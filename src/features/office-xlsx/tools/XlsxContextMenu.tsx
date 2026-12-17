/**
 * 表格右键菜单（稿 3、4）：外观同 PPT 右键菜单（ContextMenuShell + EditMenuItem 的行样式），
 * 带二级菜单（插入 / 删除 / 选择性粘贴 / 排序）。内容由 contextMenuModel 算，本组件只负责画和执行。
 */
import {
  ArrowDownWideNarrow,
  ArrowUpDown,
  ArrowUpNarrowWide,
  BetweenHorizontalStart,
  BetweenVerticalStart,
  Check,
  ChevronRight,
  ClipboardPaste,
  ClipboardPenLine,
  Copy,
  Eraser,
  Eye,
  EyeOff,
  Grid2x2,
  Link,
  MessageSquarePlus,
  MessagesSquare,
  MoveHorizontal,
  MoveVertical,
  PanelBottom,
  PanelLeft,
  PanelRight,
  PanelTop,
  Quote,
  Scissors,
  Snowflake,
  Square,
  SquareDashed,
  TextCursorInput,
  Trash2,
  type LucideIcon,
} from "../../../shared/ui/icons";
import { useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { EDIT_MENU_BOUNDARY_PADDING, EDIT_MENU_ICON_SIZE } from "../../../shared/ui/editMenu";
import {
  CONTEXT_MENU_DIVIDER_CLASS,
  CONTEXT_MENU_MIN_WIDTH_CLASS,
  CONTEXT_MENU_OVERLAY_Z_CLASS,
  CONTEXT_MENU_PANEL_CLASS,
  ContextMenuShell,
  contextMenuItemClass,
  DropdownShell,
} from "../../../shared/ui/overlay";
import {
  XLSX_MENU_DIVIDER,
  type XlsxMenuEntry,
  type XlsxMenuItem,
  type XlsxToolAction,
  type XlsxToolIcon,
} from "./toolTypes";
import { useMenuLabel } from "./menuLabel";

export const XLSX_CONTEXT_MENU_TEST_ID = "xlsx-tools-context-menu";

const ICONS: Record<XlsxToolIcon, LucideIcon> = {
  cut: Scissors,
  copy: Copy,
  paste: ClipboardPaste,
  pasteSpecial: ClipboardPenLine,
  insertRow: BetweenHorizontalStart,
  insertCol: BetweenVerticalStart,
  deleteRow: Trash2,
  deleteCol: Trash2,
  clear: Eraser,
  sortAsc: ArrowUpNarrowWide,
  sortDesc: ArrowDownWideNarrow,
  sortCustom: ArrowUpDown,
  freeze: Snowflake,
  width: MoveHorizontal,
  height: MoveVertical,
  hide: EyeOff,
  unhide: Eye,
  freezeRow: PanelTop,
  freezeCol: PanelLeft,
  unfreeze: Grid2x2,
  borderAll: Grid2x2,
  borderOutside: Square,
  borderTop: PanelTop,
  borderBottom: PanelBottom,
  borderLeft: PanelLeft,
  borderRight: PanelRight,
  borderNone: SquareDashed,
  // 与选区浮条的按钮同图标
  copyRef: Link,
  quoteToChat: Quote,
  annotate: MessageSquarePlus,
  annotateToChat: TextCursorInput,
  annotateNewChat: MessagesSquare,
};

export type XlsxContextMenuState = { x: number; y: number; entries: XlsxMenuEntry[] };

function MenuRow({
  entry,
  onRun,
  trailing,
  rowProps,
  buttonRef,
}: {
  entry: XlsxMenuItem;
  onRun?: () => void;
  trailing?: ReactNode;
  rowProps?: Record<string, unknown>;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  const label = useMenuLabel()(entry.label);
  const Icon = entry.checked ? Check : entry.icon ? ICONS[entry.icon] : null;
  return (
    <button
      ref={buttonRef}
      type="button"
      role={entry.checked === undefined ? "menuitem" : "menuitemradio"}
      aria-checked={entry.checked}
      disabled={entry.disabled}
      aria-haspopup={entry.children ? "menu" : undefined}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onRun}
      className={`${contextMenuItemClass()} justify-between`}
      {...rowProps}
    >
      <span className="flex items-center gap-2">
        <span className="inline-flex w-[15px] justify-center">
          {Icon ? <Icon size={EDIT_MENU_ICON_SIZE} /> : null}
        </span>
        {label}
      </span>
      {trailing ?? <span className="ml-6 text-caption text-fg-subtle">{entry.shortcut ?? ""}</span>}
    </button>
  );
}

function SubMenu({
  entry,
  open,
  onOpenChange,
  onRun,
}: {
  entry: XlsxMenuItem;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRun: (action: XlsxToolAction) => void;
}) {
  return (
    <DropdownShell
      open={open && !entry.disabled}
      onOpenChange={onOpenChange}
      placement="right-start"
      offset={4}
      role="menu"
      boundaryPadding={EDIT_MENU_BOUNDARY_PADDING}
      className={`${CONTEXT_MENU_PANEL_CLASS} ${CONTEXT_MENU_OVERLAY_Z_CLASS}`}
      // 不用 getReferenceProps：它带的点击切换会把悬停刚打开的二级菜单又关掉。开合全由本组件控制。
      trigger={({ ref }) => (
        <MenuRow
          entry={entry}
          buttonRef={ref}
          onRun={() => onOpenChange(true)}
          trailing={<ChevronRight size={13} className="ml-6 text-fg-subtle" />}
          rowProps={{
            onMouseEnter: () => onOpenChange(true),
            onKeyDown: (event: KeyboardEvent) => {
              if (event.key === "ArrowRight") onOpenChange(true);
            },
            "aria-expanded": open,
          }}
        />
      )}
    >
      <XlsxMenuEntries entries={entry.children ?? []} onRun={onRun} />
    </DropdownShell>
  );
}

/** 菜单项列表（右键菜单和工具栏下拉共用）；extra 接在最后（批 4 的「插入图片」）。 */
export function XlsxMenuEntries({
  entries,
  onRun,
  extra,
}: {
  entries: XlsxMenuEntry[];
  onRun: (action: XlsxToolAction) => void;
  extra?: ReactNode;
}) {
  const [openSub, setOpenSub] = useState<string | null>(null);
  return (
    <>
      {entries.map((entry, index) => {
        if (entry === XLSX_MENU_DIVIDER) {
          // 分隔线没有自己的 id，位置就是它的身份。
          return <div key={`divider-${index}`} className={CONTEXT_MENU_DIVIDER_CLASS} />;
        }
        if (entry.children) {
          return (
            <SubMenu
              key={entry.id}
              entry={entry}
              open={openSub === entry.id}
              onOpenChange={(open) => setOpenSub(open ? entry.id : null)}
              onRun={onRun}
            />
          );
        }
        const { action } = entry;
        return (
          <div key={entry.id} onMouseEnter={() => setOpenSub(null)}>
            <MenuRow entry={entry} onRun={action ? () => onRun(action) : undefined} />
          </div>
        );
      })}
      {extra}
    </>
  );
}

/**
 * 点任何一项都先关菜单，再在下一个宏任务里执行（同 PptxContextMenu：弹层卸载时会把焦点还回去，
 * 同步执行的话刚打开的浮层输入框会被抢走焦点）。
 */
export function XlsxContextMenu({
  menu,
  onClose,
  onRun,
}: {
  menu: XlsxContextMenuState | null;
  onClose: () => void;
  onRun: (action: XlsxToolAction) => void;
}) {
  const { t } = useTranslation("editor");
  if (!menu) return null;
  return (
    <ContextMenuShell
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      pointerAnchor={{ x: menu.x, y: menu.y }}
      boundaryPadding={EDIT_MENU_BOUNDARY_PADDING}
      className={`${CONTEXT_MENU_OVERLAY_Z_CLASS} ${CONTEXT_MENU_MIN_WIDTH_CLASS}`}
      floatingProps={{
        "data-testid": XLSX_CONTEXT_MENU_TEST_ID,
        "aria-label": t("office.xlsxTools.menu.label"),
      }}
    >
      <XlsxMenuEntries
        entries={menu.entries}
        onRun={(action) => {
          onClose();
          window.setTimeout(() => onRun(action));
        }}
      />
    </ContextMenuShell>
  );
}
