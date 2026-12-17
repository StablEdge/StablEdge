import type { AnnotationColor } from "./constants";

interface ColorSwatchProps {
  color: AnnotationColor;
  label: string;
  selected?: boolean;
  onClick?: () => void;
}

/** 高亮颜色圆点；有 onClick 时是按钮，否则只做颜色标识。 */
export function ColorSwatch({ color, label, selected = false, onClick }: ColorSwatchProps) {
  const dot = (
    <span
      aria-hidden="true"
      data-color={color}
      className={`sd-annotation-swatch block h-3 w-3 rounded-full transition-shadow ${
        selected ? "ring-[1.5px] ring-fg-muted ring-offset-2 ring-offset-surface-elevated" : ""
      }`}
    />
  );
  if (!onClick) return dot;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={selected}
      onClick={onClick}
      className="flex h-7 w-7 items-center justify-center rounded-lg hover:bg-surface-hover"
    >
      {dot}
    </button>
  );
}
