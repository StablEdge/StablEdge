/**
 * 工作表标签的零件（稿 7、10）：原地改名框、标签右键菜单、＋ 按钮。
 * 批 1 的标签条可以直接挂这些零件，也可以整条用 XlsxSheetTabs。
 */
import { FilePlus2, Pencil, Plus, Trash2 } from "../../../shared/ui/icons";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { EDIT_MENU_BOUNDARY_PADDING, EDIT_MENU_ICON_SIZE } from "../../../shared/ui/editMenu";
import {
  CONTEXT_MENU_MIN_WIDTH_CLASS,
  CONTEXT_MENU_OVERLAY_Z_CLASS,
  ContextMenuShell,
  contextMenuItemClass,
} from "../../../shared/ui/overlay";
import { OverlayShell } from "../../../shared/ui/overlay/OverlayShell";
import { XLSX_SHEET_NAME_MAX, type XlsxSheetNameError } from "./sheetNames";
import type { XlsxSheetActions } from "./useXlsxSheetActions";

export const XLSX_SHEET_MENU_TEST_ID = "xlsx-tools-sheet-menu";
export const XLSX_SHEET_RENAME_TEST_ID = "xlsx-tools-sheet-rename";
export const XLSX_SHEET_ADD_TEST_ID = "xlsx-tools-sheet-add";

/** 改名报错气泡与输入框的间距（px）。 */
const SHEET_NAME_ERROR_OFFSET = 6;

const ignoreDismiss = () => undefined;

/** 打开时名字全选；Enter 确认、Esc 取消、点别处也算确认（不合法就当取消）。 */
export function XlsxSheetRenameInput({
  sheetId,
  initial,
  actions,
}: {
  sheetId: string;
  initial: string;
  actions: XlsxSheetActions;
}) {
  const { t } = useTranslation("editor");
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(initial);
  const [shownError, setShownError] = useState<XlsxSheetNameError | null>(null);
  // 报错气泡按输入框定位（OverlayShell 要元素本身，挂载后才有）
  const [anchor, setAnchor] = useState<HTMLInputElement | null>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
    setAnchor(inputRef.current);
  }, []);
  const liveError = actions.renameError(sheetId, value);
  // 输入时只提示「重名」「非法字符」这类，空名等按 Enter 时再说。
  const error = shownError ?? (liveError === "empty" ? null : liveError);
  // 气泡收起动画播完前还在，留着上一条报错的字，免得缩成空的红条
  const lastError = useRef(error);
  if (error) lastError.current = error;
  const bubbleError = error ?? lastError.current;
  // 确认 / 取消后输入框卸载时可能还会触发 blur，别再发一次。
  const done = useRef(false);
  const commit = () => {
    if (done.current) return;
    const next = actions.commitRename(sheetId, value);
    done.current = next === null;
    setShownError(next);
  };
  const cancel = () => {
    done.current = true;
    actions.cancelRename();
  };
  return (
    <span className="relative inline-flex">
      <input
        ref={inputRef}
        data-testid={XLSX_SHEET_RENAME_TEST_ID}
        aria-label={t("office.xlsxTools.sheet.renameLabel")}
        aria-invalid={error ? true : undefined}
        value={value}
        maxLength={XLSX_SHEET_NAME_MAX * 2}
        spellCheck={false}
        onChange={(event) => {
          setValue(event.currentTarget.value);
          setShownError(null);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            cancel();
          }
        }}
        onBlur={() => {
          if (done.current) return;
          if (actions.renameError(sheetId, value)) cancel();
          else commit();
        }}
        style={{ width: `${Math.max(84, [...value].length * 8 + 24)}px` }}
        className={`h-6 rounded-md border bg-surface px-1.5 text-caption text-fg outline-none ${
          error
            ? "border-danger ring-2 ring-danger/20"
            : "border-brand-500 ring-2 ring-brand-500/20"
        }`}
      />
      {/* 报错跟着名字走，改对了才收；Esc / 点别处由输入框自己确认或取消，气泡不单独关 */}
      <OverlayShell
        open={Boolean(error && anchor)}
        onOpenChange={ignoreDismiss}
        positionReference={anchor}
        placement="top-start"
        offset={SHEET_NAME_ERROR_OFFSET}
        role="tooltip"
        className="pointer-events-none whitespace-nowrap rounded-md bg-danger px-2 py-1 text-caption text-white shadow-md"
      >
        {bubbleError ? (
          <span role="alert">
            {t(`office.xlsxTools.sheet.nameError.${bubbleError}`, { max: XLSX_SHEET_NAME_MAX })}
          </span>
        ) : null}
      </OverlayShell>
    </span>
  );
}

export type XlsxSheetMenuState = { x: number; y: number; sheetId: string };

export function XlsxSheetTabMenu({
  menu,
  actions,
  onClose,
}: {
  menu: XlsxSheetMenuState | null;
  actions: XlsxSheetActions;
  onClose: () => void;
}) {
  const { t } = useTranslation("editor");
  if (!menu) return null;
  // 先关菜单，下一个宏任务再执行（改名框要拿焦点，同 XlsxContextMenu）。
  const run = (fn: () => void) => () => {
    onClose();
    window.setTimeout(fn);
  };
  const row = (
    Icon: typeof Plus,
    labelKey: string,
    onClick: () => void,
    opts: { disabled?: boolean; danger?: boolean; hint?: string } = {},
  ) => (
    <button
      type="button"
      role="menuitem"
      disabled={opts.disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={run(onClick)}
      className={`${contextMenuItemClass()} justify-between ${opts.danger ? "text-danger" : ""}`}
    >
      <span className="flex items-center gap-2">
        <Icon size={EDIT_MENU_ICON_SIZE} />
        {t(labelKey)}
      </span>
      <span className="ml-6 text-caption text-fg-subtle">{opts.hint ?? ""}</span>
    </button>
  );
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
        "data-testid": XLSX_SHEET_MENU_TEST_ID,
        "aria-label": t("office.xlsxTools.sheet.menuLabel"),
      }}
    >
      {row(FilePlus2, "office.xlsxTools.sheet.add", actions.add)}
      {row(Pencil, "office.xlsxTools.sheet.rename", () => actions.startRename(menu.sheetId), {
        hint: t("office.xlsxTools.sheet.renameHint"),
      })}
      {row(Trash2, "office.xlsxTools.sheet.delete", () => actions.remove(menu.sheetId), {
        disabled: !actions.canDelete,
        danger: true,
      })}
    </ContextMenuShell>
  );
}

export function XlsxSheetAddButton({ actions }: { actions: XlsxSheetActions }) {
  const { t } = useTranslation("editor");
  if (!actions.editable) return null;
  const label = t("office.xlsxTools.sheet.add");
  return (
    <button
      type="button"
      data-testid={XLSX_SHEET_ADD_TEST_ID}
      title={label}
      aria-label={label}
      onClick={actions.add}
      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg"
    >
      <Plus size={14} />
    </button>
  );
}
