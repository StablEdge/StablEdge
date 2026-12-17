import type { ReactNode } from "react";
import {
  ArrowUpRight,
  Brush,
  Circle,
  MousePointer2,
  Redo2,
  Square,
  Trash2,
  Type,
  Undo2,
  type LucideIcon,
} from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { iconToggleClass } from "../../../shared/ui/fieldControlStyles";
import { HoverTip } from "../../../shared/ui/overlay/HoverTip";
import { MEDIA_TIP_Z_CLASS } from "../viewer/mediaViewerConstants";
import {
  ANNOTATOR_COLOR_IDS,
  ANNOTATOR_COLOR_VALUES,
  ANNOTATOR_TOOL_SHORTCUTS,
  ANNOTATOR_TOOLS,
  FONT_SIZE_PREVIEW_CLASS,
  FONT_SIZE_TIERS,
  LINE_WIDTH_PREVIEW_PX,
  LINE_WIDTH_TIERS,
  MONO_SWATCH_BACKGROUND,
  type AnnotatorColorId,
  type AnnotatorTool,
  type FontSizeTier,
  type LineWidthTier,
} from "./annotatorConstants";

const TOOL_ICONS: Readonly<Record<AnnotatorTool, LucideIcon>> = {
  select: MousePointer2,
  text: Type,
  ellipse: Circle,
  rect: Square,
  pen: Brush,
  arrow: ArrowUpRight,
};

const ICON_SIZE = 16;
const BUTTON_BASE = "flex h-8 w-8 shrink-0 items-center justify-center disabled:opacity-40";
const ACTION_BUTTON_CLASS = `${BUTTON_BASE} rounded text-fg-secondary hover:bg-surface-hover hover:text-fg disabled:hover:bg-transparent`;
const SWATCH_CLASS = "h-5 w-5 rounded-full border border-line-strong";

export interface AnnotatorToolbarProps {
  tool: AnnotatorTool;
  colorId: AnnotatorColorId;
  lineWidthTier: LineWidthTier;
  fontSizeTier: FontSizeTier;
  canUndo: boolean;
  canRedo: boolean;
  hasSelection: boolean;
  onToolChange: (tool: AnnotatorTool) => void;
  onColorChange: (id: AnnotatorColorId) => void;
  onLineWidthChange: (tier: LineWidthTier) => void;
  onFontSizeChange: (tier: FontSizeTier) => void;
  onUndo: () => void;
  onRedo: () => void;
  onDelete: () => void;
  /** `floating` 自带外框（单独摆放）；`inline` 只是一组按钮，放进外层工具栏。 */
  variant?: AnnotatorToolbarVariant;
}

export type AnnotatorToolbarVariant = "floating" | "inline";

const VARIANT_CLASS: Readonly<Record<AnnotatorToolbarVariant, string>> = {
  floating:
    "flex items-center gap-1 rounded-lg border border-line bg-surface-elevated/95 p-1 shadow-lg backdrop-blur",
  inline: "flex shrink-0 items-center gap-1",
};

function Separator() {
  return <span className="mx-1 h-5 w-px shrink-0 bg-line" aria-hidden="true" />;
}

function ToggleButton({
  active,
  label,
  onClick,
  children,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <HoverTip label={label} layerClassName={MEDIA_TIP_Z_CLASS}>
      {({ ref, getReferenceProps, tipHandlers }) => (
        <button
          {...getReferenceProps(tipHandlers)}
          ref={ref}
          type="button"
          onClick={onClick}
          aria-label={label}
          aria-pressed={active}
          className={`${BUTTON_BASE} ${iconToggleClass(active)}`}
        >
          {children}
        </button>
      )}
    </HoverTip>
  );
}

function ActionButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <HoverTip label={label} layerClassName={MEDIA_TIP_Z_CLASS}>
      {({ ref, getReferenceProps, tipHandlers }) => (
        <button
          {...getReferenceProps(tipHandlers)}
          ref={ref}
          type="button"
          onClick={onClick}
          disabled={disabled}
          aria-label={label}
          className={ACTION_BUTTON_CLASS}
        >
          {children}
        </button>
      )}
    </HoverTip>
  );
}

/**
 * 编辑器浮动工具条：工具 | 颜色 | 线宽或字号 | 撤销 / 重做 / 删除。
 * 属性段随工具变化（视觉稿四-2）：文字工具显示字号；选择工具不显示颜色和粗细。
 */
export function AnnotatorToolbar(props: AnnotatorToolbarProps) {
  const { t } = useTranslation("chat");
  const { tool, variant = "floating" } = props;
  const showStyle = tool !== "select";
  return (
    <div
      role={variant === "floating" ? "toolbar" : "group"}
      aria-label={t("imageEditor.toolbarLabel")}
      className={VARIANT_CLASS[variant]}
    >
      {ANNOTATOR_TOOLS.map((id) => {
        const Icon = TOOL_ICONS[id];
        const label = t("imageEditor.toolWithKey", {
          tool: t(`imageEditor.tool.${id}`),
          key: ANNOTATOR_TOOL_SHORTCUTS[id].toUpperCase(),
        });
        return (
          <ToggleButton
            key={id}
            active={tool === id}
            label={label}
            onClick={() => props.onToolChange(id)}
          >
            <Icon size={ICON_SIZE} />
          </ToggleButton>
        );
      })}
      {showStyle && (
        <>
          <Separator />
          {ANNOTATOR_COLOR_IDS.map((id) => (
            <ToggleButton
              key={id}
              active={props.colorId === id}
              label={t(`imageEditor.color.${id}`)}
              onClick={() => props.onColorChange(id)}
            >
              <span
                className={SWATCH_CLASS}
                style={{
                  background: id === "mono" ? MONO_SWATCH_BACKGROUND : ANNOTATOR_COLOR_VALUES[id],
                }}
              />
            </ToggleButton>
          ))}
          <Separator />
          {tool === "text"
            ? FONT_SIZE_TIERS.map((tier) => (
                <ToggleButton
                  key={tier}
                  active={props.fontSizeTier === tier}
                  label={t(`imageEditor.fontSize.${tier}`)}
                  onClick={() => props.onFontSizeChange(tier)}
                >
                  <span className={FONT_SIZE_PREVIEW_CLASS[tier]}>
                    {t(`imageEditor.fontSizeShort.${tier}`)}
                  </span>
                </ToggleButton>
              ))
            : LINE_WIDTH_TIERS.map((tier) => (
                <ToggleButton
                  key={tier}
                  active={props.lineWidthTier === tier}
                  label={t(`imageEditor.lineWidth.${tier}`)}
                  onClick={() => props.onLineWidthChange(tier)}
                >
                  <span
                    className="w-4 rounded-full bg-current"
                    style={{ height: LINE_WIDTH_PREVIEW_PX[tier] }}
                  />
                </ToggleButton>
              ))}
        </>
      )}
      <Separator />
      <ActionButton label={t("imageEditor.undo")} disabled={!props.canUndo} onClick={props.onUndo}>
        <Undo2 size={ICON_SIZE} />
      </ActionButton>
      <ActionButton label={t("imageEditor.redo")} disabled={!props.canRedo} onClick={props.onRedo}>
        <Redo2 size={ICON_SIZE} />
      </ActionButton>
      <ActionButton
        label={t("imageEditor.deleteSelected")}
        disabled={!props.hasSelection}
        onClick={props.onDelete}
      >
        <Trash2 size={ICON_SIZE} />
      </ActionButton>
    </div>
  );
}
