import {
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type LiHTMLAttributes,
  type ReactNode,
  type RefObject,
} from "react";
import {
  DATA_LIST_EXPANDED_ATTR,
  DATA_LIST_EXPANDED_SELECTOR,
  DATA_LIST_ROW_CLASS,
  DATA_LIST_ROW_MAIN_CLASS,
  DATA_LIST_ROW_OVERLAY_HOST_CLASS,
  DATA_LIST_ROW_OVERLAY_MAIN_CLASS,
  DATA_LIST_ROW_SELECTED_CLASS,
  DATA_LIST_TRAILING_OVERLAY_BG_CLASS,
  DATA_LIST_TRAILING_OVERLAY_CLASS,
  DATA_LIST_TRAILING_OVERLAY_IDLE_CLASS,
  DATA_LIST_TRAILING_OVERLAY_PINNED_CLASS,
  type DataListTrailingPlacement,
} from "./dataListConstants";

/** 透传到主区域按钮上的属性（data-*、aria-current 等）；点击、类型与样式由行自己管。 */
export type DataListActivateProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "children" | "className" | "onClick" | "type"
> & { [key: `data-${string}`]: string | undefined };

export type DataListRowProps = Omit<
  LiHTMLAttributes<HTMLLIElement>,
  "children" | "className" | "onClick"
> & {
  /** 主区域内容；给了 `onActivate` 时整块是一个按钮。 */
  children: ReactNode;
  /** 点主区域的动作（如打开详情）；不传时主区域只是静态容器。 */
  onActivate?: () => void;
  /** 主区域按钮的无障碍名称。 */
  activateLabel?: string;
  /** 右侧附加槽（开关、更多菜单等），点击不会触发 `onActivate`。 */
  trailing?: ReactNode;
  /** 主区域按钮上的附加属性（只在给了 `onActivate` 时生效）。 */
  activateProps?: DataListActivateProps;
  /** 选中态：行底色高亮，浮层附加槽一直显示。 */
  selected?: boolean;
  /** 附加槽的摆法；不传即原来的行尾排布。`overlay` 浮在行右端，不挤动表格列。 */
  trailingPlacement?: DataListTrailingPlacement;
  /** 浮层附加槽的位置与宽度（如 `right-0 max-w-md`），只在 `overlay` 时生效。 */
  trailingClassName?: string;
};

/** 不传 overlay / selected 时就是原来的 `DATA_LIST_ROW_CLASS`。 */
function rowClassOf(overlay: boolean, selected: boolean): string {
  const parts = [DATA_LIST_ROW_CLASS];
  if (overlay) parts.push(DATA_LIST_ROW_OVERLAY_HOST_CLASS);
  if (selected) parts.push(DATA_LIST_ROW_SELECTED_CLASS);
  return parts.join(" ");
}

/** 浮层里有没有展开着的触发器（弹层 / 菜单打开时触发器带 `aria-expanded="true"`）。 */
function useHasExpanded(ref: RefObject<HTMLElement | null>): boolean {
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const check = () => setExpanded(node.querySelector(DATA_LIST_EXPANDED_SELECTOR) !== null);
    check();
    const observer = new MutationObserver(check);
    observer.observe(node, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [DATA_LIST_EXPANDED_ATTR],
    });
    return () => observer.disconnect();
  }, [ref]);
  return expanded;
}

/**
 * 浮在行右端的附加槽。焦点进到里面（含经 portal 弹出的弹层：React 的焦点事件沿组件树冒泡）
 * 或里面有展开着的弹层 / 菜单时钉住，鼠标移开也不收起；都没有了才回到「悬停 / 行内聚焦才出现」。
 */
function TrailingOverlay({
  children,
  selected,
  className,
}: {
  children: ReactNode;
  selected: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(false);
  const expanded = useHasExpanded(ref);
  const pinned = selected || focused || expanded;
  const state = pinned
    ? DATA_LIST_TRAILING_OVERLAY_PINNED_CLASS
    : DATA_LIST_TRAILING_OVERLAY_IDLE_CLASS;
  const bg = selected ? DATA_LIST_ROW_SELECTED_CLASS : DATA_LIST_TRAILING_OVERLAY_BG_CLASS;
  return (
    <div
      ref={ref}
      data-trailing="overlay"
      data-pinned={pinned}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        // 浮层内部换焦点不算离开；进 portal 弹层时 blur/focus 在同一任务里先后到达，不会闪。
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
        setFocused(false);
      }}
      className={[DATA_LIST_TRAILING_OVERLAY_CLASS, bg, state, className].filter(Boolean).join(" ")}
    >
      {children}
    </div>
  );
}

/** 通用列表行：左侧主区域 + 右侧附加槽。其余属性（data-*、aria-*）透传到 `<li>`。 */
export function DataListRow({
  children,
  onActivate,
  activateLabel,
  trailing,
  activateProps,
  selected = false,
  trailingPlacement = "inline",
  trailingClassName,
  ...rest
}: DataListRowProps) {
  const overlay = trailingPlacement === "overlay";
  const mainClass = overlay
    ? `${DATA_LIST_ROW_MAIN_CLASS} ${DATA_LIST_ROW_OVERLAY_MAIN_CLASS}`
    : DATA_LIST_ROW_MAIN_CLASS;
  return (
    <li {...rest} className={rowClassOf(overlay, selected)}>
      {onActivate ? (
        <button
          {...activateProps}
          type="button"
          onClick={onActivate}
          className={mainClass}
          aria-label={activateLabel}
        >
          {children}
        </button>
      ) : (
        <div className={mainClass}>{children}</div>
      )}
      {overlay ? (
        <TrailingOverlay selected={selected} className={trailingClassName}>
          {trailing}
        </TrailingOverlay>
      ) : (
        trailing
      )}
    </li>
  );
}
