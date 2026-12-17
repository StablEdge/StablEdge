/**
 * 查看器工具栏的按钮与分隔线：查看态和编辑态共用一套样式。
 * 工具栏底色是浮层表面（`bg-surface-elevated`），按钮跟随前景 token。
 */
import type { MouseEvent, ReactNode } from "react";
import { HoverTip } from "../../../shared/ui/overlay/HoverTip";
import { MEDIA_TIP_Z_CLASS } from "./mediaViewerConstants";

export const MEDIA_TOOLBAR_ICON_SIZE = 16;
export const MEDIA_TOOLBAR_CLOSE_ICON_SIZE = 18;

const TEXT_LAYOUT_CLASS =
  "flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-body";
const ICON_LAYOUT_CLASS = "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg";
const COMMON_CLASS = "transition-colors disabled:cursor-not-allowed disabled:opacity-40";
const TONE_CLASS = {
  secondary: "text-fg-secondary hover:bg-surface-hover hover:text-fg",
  primary: "bg-brand-600 font-medium text-on-accent hover:bg-brand-700",
} as const;

export type MediaToolbarButtonTone = keyof typeof TONE_CLASS;

export interface MediaToolbarButtonProps {
  label: string;
  /** 悬停提示；缺省用 label。 */
  hint?: string;
  icon?: ReactNode;
  /** 为 true 时图标后显示文字；否则只显示图标（文字进 aria-label 和轻提示）。 */
  text?: boolean;
  tone?: MediaToolbarButtonTone;
  disabled?: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}

export function MediaToolbarButton({
  label,
  hint,
  icon,
  text,
  tone = "secondary",
  disabled,
  onClick,
}: MediaToolbarButtonProps) {
  const layout = text ? TEXT_LAYOUT_CLASS : ICON_LAYOUT_CLASS;
  return (
    <HoverTip label={hint ?? label} layerClassName={MEDIA_TIP_Z_CLASS}>
      {({ ref, getReferenceProps, tipHandlers }) => (
        <button
          {...getReferenceProps(tipHandlers)}
          ref={ref}
          type="button"
          onClick={onClick}
          disabled={disabled}
          className={`${layout} ${TONE_CLASS[tone]} ${COMMON_CLASS}`}
          aria-label={label}
        >
          {icon}
          {text && <span>{label}</span>}
        </button>
      )}
    </HoverTip>
  );
}

export function MediaToolbarSeparator() {
  return <span className="mx-1 h-5 w-px shrink-0 bg-line" aria-hidden="true" />;
}
