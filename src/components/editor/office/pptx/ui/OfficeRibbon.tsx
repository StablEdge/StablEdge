import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  ChevronLeft,
  ChevronRight,
  Italic,
  Underline,
  ZoomIn,
  ZoomOut,
} from "../../../../../shared/ui/icons";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ResponsiveToolbar } from "../../../../../shared/ui/toolbar";
import { OfficeOpenExternalButton } from "../../OfficeOpenExternalButton";
import {
  HPT_PER_POINT,
  PPTX_ALIGN,
  pendingChangesLabel,
  slideLabel,
  type PptxAlign,
} from "../constants";
import { FONT_FAMILY_OPTIONS, FONT_SIZE_OPTIONS_PT } from "../pptxStyleOptions";
import type { PptxShapeStyle } from "../model/pptxModelSelectors";

export type StylePatch = Partial<PptxShapeStyle>;

interface OfficeRibbonProps {
  currentSlideIndex: number;
  slideCount: number;
  selectionStyle: PptxShapeStyle | null;
  zoom: number;
  dirty: boolean;
  pendingCount: number;
  path: string;
  onPrevSlide: () => void;
  onNextSlide: () => void;
  onSetStyle: (patch: StylePatch) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  /** 保存按钮等（由容器传入，放在「用系统应用打开」之前）。 */
  saveControls?: ReactNode;
  /** 追加在缩放之后的按钮组（例如批注）；组前的分隔线由传入方自己带。 */
  extraGroups?: ReactNode;
  /** 排在最前面的按钮组（撤销 / 重做）；组后的分隔线由传入方自己带。 */
  leadingGroups?: ReactNode;
}

/** 工具栏里只有图标的普通按钮（翻页、缩放、撤销 / 重做共用）。 */
export function NavButton({
  onClick,
  disabled,
  title,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className="flex h-7 items-center gap-1 rounded-md px-2 text-body text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-40 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  );
}

function ToggleButton({
  active,
  disabled,
  title,
  onClick,
  children,
}: {
  active: boolean;
  disabled: boolean;
  title: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors disabled:opacity-40 ${
        active
          ? "bg-brand-100 text-brand-700"
          : "text-fg-secondary hover:bg-surface-hover hover:text-fg"
      }`}
    >
      {children}
    </button>
  );
}

/**
 * PPTX 人工编辑工具栏：幻灯片导航 + 选区驱动的字体/字号/粗斜下/颜色/对齐。
 * 容器是 ResponsiveToolbar：窄了带文字的按钮（批注、保存）只显示图标，再窄才整按钮换行。
 */
export function OfficeRibbon({
  currentSlideIndex,
  slideCount,
  selectionStyle,
  zoom,
  dirty,
  pendingCount,
  path,
  onPrevSlide,
  onNextSlide,
  onSetStyle,
  onZoomIn,
  onZoomOut,
  onZoomReset,
  saveControls,
  extraGroups,
  leadingGroups,
}: OfficeRibbonProps) {
  const { t } = useTranslation("editor");
  const s = selectionStyle;
  const disabled = s === null;
  const sizePt = s?.fontSizeHpt ? Math.round(s.fontSizeHpt / HPT_PER_POINT) : "";
  const controlCls =
    "h-7 rounded-md border border-line bg-surface px-1.5 text-body text-fg disabled:opacity-40";

  const alignButtons: { value: PptxAlign; title: string; icon: typeof AlignLeft }[] = [
    { value: PPTX_ALIGN.LEFT, title: t("office.pptx.alignLeft"), icon: AlignLeft },
    { value: PPTX_ALIGN.CENTER, title: t("office.pptx.alignCenter"), icon: AlignCenter },
    { value: PPTX_ALIGN.RIGHT, title: t("office.pptx.alignRight"), icon: AlignRight },
  ];

  return (
    <ResponsiveToolbar className="shrink-0 gap-1 border-b border-line px-2 py-1.5">
      {leadingGroups}
      <NavButton
        onClick={onPrevSlide}
        disabled={currentSlideIndex <= 0}
        title={t("office.pptx.prevSlide")}
      >
        <ChevronLeft size={14} />
      </NavButton>
      <span className="min-w-16 text-center text-body text-fg-secondary">
        {slideCount > 0 ? slideLabel(currentSlideIndex + 1) : "—"}
      </span>
      <NavButton
        onClick={onNextSlide}
        disabled={currentSlideIndex >= slideCount - 1}
        title={t("office.pptx.nextSlide")}
      >
        <ChevronRight size={14} />
      </NavButton>

      <div className="mx-1 h-5 w-px bg-line" />

      <select
        title={t("office.pptx.fontFamily")}
        disabled={disabled}
        value={s?.fontFamily ?? ""}
        onChange={(e) => onSetStyle({ fontFamily: e.target.value })}
        className={`${controlCls} w-32`}
      >
        <option value="" disabled>
          {t("office.pptx.fontFamily")}
        </option>
        {FONT_FAMILY_OPTIONS.map((f) => (
          <option key={f} value={f}>
            {f}
          </option>
        ))}
      </select>

      <select
        title={t("office.pptx.fontSize")}
        disabled={disabled}
        value={sizePt}
        onChange={(e) => onSetStyle({ fontSizeHpt: Number(e.target.value) * HPT_PER_POINT })}
        className={`${controlCls} w-16`}
      >
        <option value="" disabled>
          {t("office.pptx.fontSize")}
        </option>
        {FONT_SIZE_OPTIONS_PT.map((pt) => (
          <option key={pt} value={pt}>
            {pt}
          </option>
        ))}
      </select>

      <ToggleButton
        active={s?.bold ?? false}
        disabled={disabled}
        title={t("office.pptx.bold")}
        onClick={() => onSetStyle({ bold: !s?.bold })}
      >
        <Bold size={14} />
      </ToggleButton>
      <ToggleButton
        active={s?.italic ?? false}
        disabled={disabled}
        title={t("office.pptx.italic")}
        onClick={() => onSetStyle({ italic: !s?.italic })}
      >
        <Italic size={14} />
      </ToggleButton>
      <ToggleButton
        active={s?.underline ?? false}
        disabled={disabled}
        title={t("office.pptx.underline")}
        onClick={() => onSetStyle({ underline: !s?.underline })}
      >
        <Underline size={14} />
      </ToggleButton>

      <label
        title={t("office.pptx.fontColor")}
        className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-surface-hover"
      >
        <input
          type="color"
          disabled={disabled}
          value={s?.colorHex ?? "#000000"}
          onChange={(e) => onSetStyle({ colorHex: e.target.value })}
          className="h-4 w-4 cursor-pointer border-0 bg-transparent p-0 disabled:opacity-40"
        />
      </label>

      <div className="mx-1 h-5 w-px bg-line" />

      {alignButtons.map(({ value, title, icon: Icon }) => (
        <ToggleButton
          key={value}
          active={s?.align === value}
          disabled={disabled}
          title={title}
          onClick={() => onSetStyle({ align: value })}
        >
          <Icon size={14} />
        </ToggleButton>
      ))}

      <div className="mx-1 h-5 w-px bg-line" />
      <NavButton onClick={onZoomOut} title={t("office.pptx.zoomOut")}>
        <ZoomOut size={14} />
      </NavButton>
      <button
        type="button"
        onClick={onZoomReset}
        title={t("office.pptx.zoomReset")}
        className="h-7 rounded-md px-2 text-body text-fg-secondary hover:bg-surface-hover"
      >
        {Math.round(zoom * 100)}%
      </button>
      <NavButton onClick={onZoomIn} title={t("office.pptx.zoomIn")}>
        <ZoomIn size={14} />
      </NavButton>
      {extraGroups}

      <div className="ml-auto flex items-center gap-2">
        {dirty && (
          <span className="rounded-full bg-warning-soft px-2 py-0.5 text-micro font-medium text-warning">
            {t("office.pptx.dirtyBadge")}
          </span>
        )}
        {pendingCount > 0 && (
          <span className="text-micro text-fg-muted">{pendingChangesLabel(pendingCount)}</span>
        )}
        {saveControls}
        <OfficeOpenExternalButton path={path} label={t("office.pptx.openSystem")} />
      </div>
    </ResponsiveToolbar>
  );
}
