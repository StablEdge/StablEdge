/**
 * 表格样式工具栏（稿 1、2、6、9）：编辑栏下面单独一行，XlsxEditorBody 只加一行挂载。
 * 只读（含大表只读、未接会话编辑）时整行不显示。按钮状态跟着活动块走（useToolbarSnapshot）。
 * 编辑区窄于 900 像素时，排序 / 冻结 / 插入 / 删除收进「⋯ 更多」（Q470）。
 * 容器是通用的 ResponsiveToolbar：按钮不被压缩、文字不折行，再窄就只显示图标、整按钮换行。
 */
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowUpNarrowWide,
  Baseline,
  BetweenHorizontalStart,
  Bold,
  Ellipsis,
  Grid2x2,
  Italic,
  PaintBucket,
  Paintbrush,
  Percent,
  Search,
  Snowflake,
  Strikethrough,
  Trash2,
  Underline,
  WrapText,
  type LucideIcon,
} from "../../../shared/ui/icons";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { XlsxStylePatch } from "../../../generated/commands";
import { localizeShortcutText } from "../../../i18n/modKey";
import { editShortcut } from "../../../shared/ui/editMenu/constants";
import { ResponsiveToolbar, ToolbarLabel } from "../../../shared/ui/toolbar";
import {
  borderMenu,
  deleteMenu,
  freezeMenu,
  insertMenu,
  moreMenu,
  sortMenu,
  XLSX_PERCENT_FMT,
  XLSX_THOUSANDS_FMT,
  XLSX_TOOLBAR_NARROW_PX,
} from "./toolbarModel";
import { TOOLBAR_BUTTON_CLASS, TOOLBAR_SEPARATOR_CLASS } from "./toolbarStyles";
import type { XlsxToolbarCtx } from "./toolTypes";
import type { XlsxTools } from "./useXlsxTools";
import { XlsxColorButton } from "./XlsxColorButton";
import { XlsxFontControls, XlsxNumFmtControl } from "./XlsxToolbarControls";
import { XlsxToolbarMenu } from "./XlsxToolbarMenu";

export const XLSX_TOOLBAR_TEST_ID = "xlsx-tools-toolbar";
/** 查找角标：主修饰键 + F（office-find 按平台认 Ctrl / ⌘）。 */
const XLSX_FIND_SHORTCUT_KEY = "F";

/** 批 4 的「插入图片」等：variant=menuItem 时放在「插入」下拉里插入行列之后。 */
export type XlsxInsertExtras = (
  ctx: XlsxToolbarCtx,
  variant: "button" | "menuItem",
  close: () => void,
) => ReactNode;

function ToggleButton({
  icon: Icon,
  label,
  pressed,
  onClick,
  onDoubleClick,
  children,
}: {
  icon: LucideIcon;
  label: string;
  pressed: boolean;
  onClick: () => void;
  onDoubleClick?: () => void;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      className={TOOLBAR_BUTTON_CLASS}
    >
      <Icon size={14} />
      {children}
    </button>
  );
}

const Separator = () => <span aria-hidden className={TOOLBAR_SEPARATOR_CLASS} />;

/** 工具栏只读时不渲染，所以用回调 ref：重新出现时也能接上宽度监听。 */
function useNarrow(el: HTMLDivElement | null): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setNarrow(entry.contentRect.width < XLSX_TOOLBAR_NARROW_PX);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return narrow;
}

export function XlsxToolbar({
  tools,
  renderInsertExtras,
  onFind,
}: {
  tools: XlsxTools;
  renderInsertExtras?: XlsxInsertExtras;
  /** 打开查找条（同 Ctrl+F）。 */
  onFind?: () => void;
}) {
  const { t } = useTranslation("editor");
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const narrow = useNarrow(root);
  const { toolbar, runToolAction } = tools;
  if (!toolbar.editable) return null;
  const { snapshot, painter, ctx } = toolbar;
  const style = snapshot?.style ?? null;
  const range = snapshot?.range ?? { r0: 0, c0: 0, r1: 0, c1: 0 };
  const active = snapshot?.active ?? { row: 0, col: 0 };
  const L = (key: string) => t(`office.xlsxTools.toolbar.${key}`);
  const applyStyle = (patch: XlsxStylePatch) => runToolAction({ type: "style", patch });
  const toggle = (
    field: "bold" | "italic" | "underline" | "strike",
    key: string,
    icon: LucideIcon,
  ) => (
    <ToggleButton
      icon={icon}
      label={L(key)}
      pressed={style?.[field] ?? false}
      onClick={() => applyStyle({ [field]: !(style?.[field] ?? false) })}
    />
  );
  const align = (value: "left" | "center" | "right", key: string, icon: LucideIcon) => (
    <ToggleButton
      icon={icon}
      label={L(key)}
      pressed={style?.hAlign === value}
      // 再点一次已按下的对齐 = 回到常规（同 Excel）。
      onClick={() => applyStyle({ h_align: style?.hAlign === value ? "general" : value })}
    />
  );
  const insertExtras = renderInsertExtras
    ? (close: () => void) => renderInsertExtras(ctx, "menuItem", close)
    : undefined;
  return (
    <ResponsiveToolbar
      ref={setRoot}
      role="toolbar"
      aria-label={L("label")}
      data-testid={XLSX_TOOLBAR_TEST_ID}
      className="shrink-0 gap-0.5 border-b border-line bg-surface-elevated px-2 py-1"
    >
      <ToggleButton
        icon={Paintbrush}
        label={L("painter")}
        pressed={painter.state !== null}
        onClick={() => painter.toggle(false)}
        onDoubleClick={() => painter.toggle(true)}
      />
      <Separator />
      <XlsxFontControls style={style} disabled={false} onStyle={applyStyle} />
      <Separator />
      {toggle("bold", "bold", Bold)}
      {toggle("italic", "italic", Italic)}
      {toggle("underline", "underline", Underline)}
      {toggle("strike", "strike", Strikethrough)}
      <Separator />
      <XlsxColorButton
        icon={Baseline}
        label={L("fontColor")}
        clearLabel={L("autoColor")}
        initial="C00000"
        onApply={(hex) => applyStyle({ font_color: hex })}
      />
      <XlsxColorButton
        icon={PaintBucket}
        label={L("fillColor")}
        clearLabel={L("noFill")}
        initial="FFD966"
        onApply={(hex) => applyStyle({ fill_color: hex })}
      />
      <XlsxToolbarMenu
        icon={Grid2x2}
        label={L("border")}
        showLabel={false}
        entries={borderMenu}
        onRun={runToolAction}
      />
      <Separator />
      {align("left", "alignLeft", AlignLeft)}
      {align("center", "alignCenter", AlignCenter)}
      {align("right", "alignRight", AlignRight)}
      <ToggleButton
        icon={WrapText}
        label={L("wrap")}
        pressed={style?.wrap ?? false}
        onClick={() => applyStyle({ wrap_text: !(style?.wrap ?? false) })}
      />
      <Separator />
      <XlsxNumFmtControl style={style} disabled={false} onStyle={applyStyle} />
      <ToggleButton
        icon={Percent}
        label={L("percent")}
        pressed={style?.numFmt === XLSX_PERCENT_FMT}
        onClick={() => applyStyle({ num_fmt: XLSX_PERCENT_FMT })}
      />
      <button
        type="button"
        title={L("thousands")}
        aria-label={L("thousands")}
        aria-pressed={style?.numFmt === XLSX_THOUSANDS_FMT}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => applyStyle({ num_fmt: XLSX_THOUSANDS_FMT })}
        className={`${TOOLBAR_BUTTON_CLASS} text-caption font-semibold`}
      >
        {L("thousandsShort")}
      </button>
      <Separator />
      {narrow ? (
        <XlsxToolbarMenu
          icon={Ellipsis}
          label={L("more")}
          entries={() => moreMenu(range, active, toolbar.freeze)}
          onRun={runToolAction}
          testId="xlsx-tools-more"
        />
      ) : null}
      {narrow && renderInsertExtras ? renderInsertExtras(ctx, "button", () => undefined) : null}
      {narrow ? null : (
        <>
          <XlsxToolbarMenu
            icon={ArrowUpNarrowWide}
            label={L("sort")}
            entries={sortMenu}
            onRun={runToolAction}
          />
          <XlsxToolbarMenu
            icon={Snowflake}
            label={L("freeze")}
            entries={() => freezeMenu(active, toolbar.freeze)}
            onRun={runToolAction}
          />
          <Separator />
          <XlsxToolbarMenu
            icon={BetweenHorizontalStart}
            label={L("insert")}
            entries={() => insertMenu(range)}
            onRun={runToolAction}
            extra={insertExtras}
          />
          <XlsxToolbarMenu
            icon={Trash2}
            label={L("delete")}
            entries={() => deleteMenu(range)}
            onRun={runToolAction}
          />
        </>
      )}
      <span className="min-w-0 flex-1 truncate pl-3 text-caption text-fg-muted" role="status">
        {painter.state ? t("office.xlsxTools.painter.hint") : null}
      </span>
      {onFind ? (
        <button
          type="button"
          title={localizeShortcutText(L("findHint"))}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onFind}
          className={TOOLBAR_BUTTON_CLASS}
        >
          <Search size={14} />
          {narrow ? null : <ToolbarLabel>{L("find")}</ToolbarLabel>}
          {narrow ? null : (
            <ToolbarLabel>
              <kbd className="text-micro text-fg-subtle">
                {editShortcut(XLSX_FIND_SHORTCUT_KEY)}
              </kbd>
            </ToolbarLabel>
          )}
        </button>
      ) : null}
    </ResponsiveToolbar>
  );
}
