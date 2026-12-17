import {
  forwardRef,
  type CSSProperties,
  type ForwardedRef,
  type HTMLAttributes,
  type ImgHTMLAttributes,
  type Ref,
} from "react";
import type { LucideIcon, LucideProps } from "lucide-react";
import {
  LUCIDE_DEFAULT_SIZE,
  THEME_ICON_KIND,
  THEMED_ICON_CLASS,
  THEMED_ICON_VAR,
} from "./constants";
import { useThemeIcon, type ThemeIconSource } from "./iconRegistry";
import "./themedIcon.css";

export type ThemedIconProps = Omit<LucideProps, "ref">;

/**
 * 只对 <svg> 有意义、或由包装层自己算的属性；其余（aria-*、data-*、事件、id、title、role、
 * tabIndex …）原样落到 <span> / <img> 上。strokeWidth 在 mask 模式下没有意义，直接忽略。
 */
const SVG_ONLY_PROP_KEYS: ReadonlySet<string> = new Set([
  "size",
  "color",
  "strokeWidth",
  "absoluteStrokeWidth",
  "children",
  "fill",
  "stroke",
  "strokeLinecap",
  "strokeLinejoin",
  "viewBox",
  "xmlns",
  "width",
  "height",
  "className",
  "style",
]);

const NUMERIC_LENGTH = /^\d+(?:\.\d+)?$/;
const KEBAB_BOUNDARY = /([a-z0-9])([A-Z])/g;

/** 图标名 → 原 lucide 组件；SlotIcon 按图标位的默认图标名取原组件时用。 */
const lucideBases = new Map<string, LucideIcon>();

export function lucideBaseOf(name: string): LucideIcon | undefined {
  return lucideBases.get(name);
}

function cssLength(value: string | number): string {
  if (typeof value === "number") return `${value}px`;
  return NUMERIC_LENGTH.test(value) ? `${value}px` : value;
}

/** 与 lucide 的 toKebabCase 同口径；类名取原组件的 displayName（别名图标如 Loader2 → loader-circle）。 */
function lucideClassOf(base: LucideIcon, fallbackName: string): string {
  const canonical = base.displayName ?? fallbackName;
  const kebab = canonical.replace(KEBAB_BOUNDARY, "$1-$2").toLowerCase();
  return `${THEMED_ICON_CLASS.LUCIDE_NAME_PREFIX}${kebab}`;
}

function hostAttributes(props: ThemedIconProps): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (!SVG_ONLY_PROP_KEYS.has(key)) out[key] = value;
  }
  return out;
}

function joinClasses(...parts: ReadonlyArray<string | undefined>): string {
  return parts.filter((part) => part !== undefined && part !== "").join(" ");
}

/**
 * 渲染一个主题图标：给了主题源就渲染同尺寸的 <span>（mask）或 <img>（image），否则交回原
 * lucide 组件，不多包一层 DOM。`allowImage` 为 false 的图标位把彩色源也按遮罩画（取 alpha 轮廓）。
 */
export function renderThemedIcon(
  base: LucideIcon,
  name: string,
  source: ThemeIconSource | null,
  props: ThemedIconProps,
  ref: ForwardedRef<SVGSVGElement>,
  allowImage = true,
) {
  const Base = base;
  if (source === null) return <Base ref={ref} {...props} />;

  const size = props.size ?? LUCIDE_DEFAULT_SIZE;
  const sizeVars: Record<string, string> = {
    [THEMED_ICON_VAR.SIZE_W]: cssLength(props.width ?? size),
    [THEMED_ICON_VAR.SIZE_H]: cssLength(props.height ?? size),
  };
  // 宿主元素换成了 span / img，ref 的元素类型跟着变；调用方拿到的仍是图标的根节点。
  const hostRef = ref as unknown as Ref<HTMLSpanElement & HTMLImageElement>;
  const lucideClass = lucideClassOf(base, name);
  const host = hostAttributes(props);

  if (source.kind === THEME_ICON_KIND.IMAGE && allowImage) {
    const ariaLabel = typeof host["aria-label"] === "string" ? host["aria-label"] : "";
    return (
      <img
        {...(host as ImgHTMLAttributes<HTMLImageElement>)}
        ref={hostRef}
        src={source.url}
        alt={ariaLabel}
        draggable={false}
        className={joinClasses(
          THEMED_ICON_CLASS.BASE,
          THEMED_ICON_CLASS.IMAGE,
          THEMED_ICON_CLASS.LUCIDE,
          lucideClass,
          props.className,
        )}
        style={{ ...sizeVars, ...props.style } as CSSProperties}
      />
    );
  }

  const maskVars: Record<string, string> = {
    ...sizeVars,
    [THEMED_ICON_VAR.URL]: `url("${source.url}")`,
  };
  if (props.color !== undefined) maskVars[THEMED_ICON_VAR.COLOR] = props.color;
  return (
    <span
      {...(host as HTMLAttributes<HTMLSpanElement>)}
      ref={hostRef}
      className={joinClasses(
        THEMED_ICON_CLASS.BASE,
        THEMED_ICON_CLASS.MASK,
        THEMED_ICON_CLASS.LUCIDE,
        lucideClass,
        props.className,
      )}
      style={{ ...maskVars, ...props.style } as CSSProperties}
    />
  );
}

/**
 * 把一个 lucide 图标包成可被主题按名字替换的同名组件；组件名、props、ref 与 lucide 完全一致。
 * 登记表（registered/*.ts）逐个调用，名字即导出名，也是主题 manifest `icons.byName` 的键。
 */
export function themedIcon(name: string, base: LucideIcon): LucideIcon {
  lucideBases.set(name, base);
  const Themed = forwardRef<SVGSVGElement, ThemedIconProps>(function ThemedIcon(props, ref) {
    const source = useThemeIcon(name);
    return renderThemedIcon(base, name, source, props, ref);
  });
  Themed.displayName = name;
  return Themed;
}
