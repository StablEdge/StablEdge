import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ICON_SLOT, SlotIcon, type IconSlot } from "../../shared/ui/icons";
import {
  ANNOTATION_COLOR_OPTIONS,
  ANNOTATION_TOOL,
  COLORED_TOOLS,
  MOSAIC_BRUSH_OPTIONS,
  SCREENSHOT_I18N_NS,
  TOOLBAR_GAP_CSS_PX,
  type AnnotationColor,
  type AnnotationTool,
  type MosaicBrush,
} from "./constants";
import { placeToolbar, type Rect, type Size } from "./geometry";

const TOOL_BUTTONS: readonly { tool: AnnotationTool; slot: IconSlot; labelKey: string }[] = [
  { tool: ANNOTATION_TOOL.RECT, slot: ICON_SLOT.SCREENSHOT_TOOL_RECT, labelKey: "toolbar.rect" },
  { tool: ANNOTATION_TOOL.ARROW, slot: ICON_SLOT.SCREENSHOT_TOOL_ARROW, labelKey: "toolbar.arrow" },
  { tool: ANNOTATION_TOOL.TEXT, slot: ICON_SLOT.SCREENSHOT_TOOL_TEXT, labelKey: "toolbar.text" },
  {
    tool: ANNOTATION_TOOL.MOSAIC,
    slot: ICON_SLOT.SCREENSHOT_TOOL_MOSAIC,
    labelKey: "toolbar.mosaic",
  },
  {
    tool: ANNOTATION_TOOL.MOSAIC_BOX,
    slot: ICON_SLOT.SCREENSHOT_TOOL_MOSAIC_BOX,
    labelKey: "toolbar.mosaicBox",
  },
];

const BUTTON_CLASS =
  "flex h-8 w-8 items-center justify-center rounded-lg transition-colors hover:bg-surface-hover disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent";
const SEPARATOR_CLASS = "mx-1 h-4 w-px bg-line";
const PANEL_CLASS = "rounded-xl border border-line bg-surface-overlay shadow-lg";

export interface OverlayToolbarProps {
  /** 选区（CSS 像素）。 */
  selection: Rect;
  tool: AnnotationTool | null;
  color: AnnotationColor;
  /** 涂抹马赛克的笔触档。 */
  brush: MosaicBrush;
  canUndo: boolean;
  busy: boolean;
  onTool: (tool: AnnotationTool) => void;
  onColor: (color: AnnotationColor) => void;
  onBrush: (brush: MosaicBrush) => void;
  onUndo: () => void;
  onCancel: () => void;
  onDone: () => void;
}

const UNMEASURED: Size = { width: 0, height: 0 };

/**
 * 选区旁的工具条：矩形 | 箭头 | 文字 | 涂抹马赛克 | 框选马赛克 | 撤销 | 取消 | 完成；选中矩形、箭头、
 * 文字时下面再出一行颜色，选中涂抹马赛克时出一行笔触大小。用应用主题 token，浅色 / 深色跟随。按钮按下不抢焦点：Enter 留给「完成」，
 * 正在输入的文字框也不会因为点工具条而失焦。
 */
export function OverlayToolbar(props: OverlayToolbarProps) {
  const { t } = useTranslation(SCREENSHOT_I18N_NS);
  const { selection, tool, color, brush, canUndo, busy } = props;
  const showColors = tool !== null && COLORED_TOOLS.includes(tool);
  const showBrush = tool === ANNOTATION_TOOL.MOSAIC;
  const rootRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>(UNMEASURED);

  useLayoutEffect(() => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    setSize((prev) =>
      prev.width === rect.width && prev.height === rect.height
        ? prev
        : { width: rect.width, height: rect.height },
    );
  }, [showColors, showBrush]);

  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const position = placeToolbar(selection, size, viewport, TOOLBAR_GAP_CSS_PX);
  const measured = size.width > 0 && size.height > 0;

  return (
    <div
      ref={rootRef}
      role="toolbar"
      aria-label={t("toolbar.label")}
      className={`absolute z-30 flex flex-col items-start gap-1.5 ${measured ? "" : "opacity-0"}`}
      style={{ left: position.x, top: position.y }}
      onPointerDown={(event) => event.preventDefault()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className={`flex items-center gap-0.5 p-1 text-fg-muted ${PANEL_CLASS}`}>
        {TOOL_BUTTONS.map((item) => {
          const active = tool === item.tool;
          return (
            <button
              key={item.tool}
              type="button"
              aria-label={t(item.labelKey)}
              aria-pressed={active}
              title={t(item.labelKey)}
              disabled={busy}
              className={`${BUTTON_CLASS} ${active ? "bg-brand-soft text-brand hover:bg-brand-soft" : ""}`}
              onClick={() => props.onTool(item.tool)}
            >
              <SlotIcon slot={item.slot} />
            </button>
          );
        })}
        <span className={SEPARATOR_CLASS} aria-hidden />
        <button
          type="button"
          aria-label={t("toolbar.undo")}
          title={t("toolbar.undo")}
          disabled={busy || !canUndo}
          className={BUTTON_CLASS}
          onClick={props.onUndo}
        >
          <SlotIcon slot={ICON_SLOT.SCREENSHOT_UNDO} />
        </button>
        <span className={SEPARATOR_CLASS} aria-hidden />
        <button
          type="button"
          aria-label={t("toolbar.cancel")}
          title={t("toolbar.cancel")}
          disabled={busy}
          className={`${BUTTON_CLASS} text-danger`}
          onClick={props.onCancel}
        >
          <SlotIcon slot={ICON_SLOT.SCREENSHOT_CANCEL} />
        </button>
        <button
          type="button"
          aria-label={t("toolbar.done")}
          title={t("toolbar.done")}
          disabled={busy}
          className={`${BUTTON_CLASS} text-success`}
          onClick={props.onDone}
        >
          <SlotIcon slot={ICON_SLOT.SCREENSHOT_DONE} />
        </button>
      </div>
      {showColors && (
        <div
          role="radiogroup"
          aria-label={t("color.label")}
          className={`flex items-center gap-2 px-2 py-1.5 ${PANEL_CLASS}`}
        >
          {ANNOTATION_COLOR_OPTIONS.map((option) => {
            const current = option.color === color;
            return (
              <button
                key={option.color}
                type="button"
                role="radio"
                aria-checked={current}
                aria-label={t(option.labelKey)}
                title={t(option.labelKey)}
                className={`h-3.5 w-3.5 rounded-full ${current ? "ring-2 ring-brand ring-offset-2 ring-offset-surface-overlay" : ""}`}
                style={{ backgroundColor: option.color }}
                onClick={() => props.onColor(option.color)}
              />
            );
          })}
        </div>
      )}
      {showBrush && (
        <div
          role="radiogroup"
          aria-label={t("brush.label")}
          className={`flex items-center gap-0.5 px-1.5 py-1 text-fg-muted ${PANEL_CLASS}`}
        >
          {MOSAIC_BRUSH_OPTIONS.map((option) => {
            const current = option.brush === brush;
            return (
              <button
                key={option.brush}
                type="button"
                role="radio"
                aria-checked={current}
                aria-label={t(option.labelKey)}
                title={t(option.labelKey)}
                className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-surface-hover ${current ? "bg-brand-soft text-brand hover:bg-brand-soft" : ""}`}
                onClick={() => props.onBrush(option.brush)}
              >
                <span
                  aria-hidden
                  className="block rounded-full bg-current"
                  style={{ width: option.dotCssPx, height: option.dotCssPx }}
                />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
