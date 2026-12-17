import {
  useCallback,
  useMemo,
  useState,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
} from "react";
import {
  RESPONSIVE_TOOLBAR_BASE_CLASS,
  RESPONSIVE_TOOLBAR_COMPACT_CLASS,
  RESPONSIVE_TOOLBAR_FULL_CLASS,
  TOOLBAR_COMPACT_ATTR,
  TOOLBAR_LABEL_CLASS,
  TOOLBAR_LABEL_COMPACT_CLASS,
} from "./toolbarConstants";
import { ToolbarLayoutContext, useToolbarCompact } from "./toolbarLayoutContext";
import { useCompactToolbar } from "./useCompactToolbar";

export interface ResponsiveToolbarProps extends HTMLAttributes<HTMLDivElement> {
  children?: ReactNode;
  /** 调用方也要拿到容器元素时传（如自己再按宽度收菜单）。 */
  ref?: Ref<HTMLDivElement>;
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === "function") ref(value);
  else if (ref) ref.current = value;
}

/**
 * 编辑器顶部固定工具条的通用容器（Word / Excel / PPT / Markdown 等共用）。
 *
 * 文字永不折行；一行放不下时整条收成「只显示图标」：按钮文字用 {@link ToolbarLabel} 包起来
 * （ActionButton 带图标时自动包），收起后文字只留给读屏，悬停提示由按钮的 title 给。
 * 连图标都放不下时整按钮换行，按钮本身不被压缩。路径、提示语这类可伸缩的项自己带
 * `min-w-0 truncate`，会先于按钮让出空间。
 *
 * 外观（gap、padding、边框、底色）由调用方经 className 给，不要再写 flex-wrap。
 */
export function ResponsiveToolbar({ className, children, ref, ...rest }: ResponsiveToolbarProps) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      setElement(node);
      assignRef(ref, node);
    },
    [ref],
  );
  const compact = useCompactToolbar(element);
  const layout = useMemo(() => ({ compact }), [compact]);
  const mode = compact ? RESPONSIVE_TOOLBAR_COMPACT_CLASS : RESPONSIVE_TOOLBAR_FULL_CLASS;
  return (
    <ToolbarLayoutContext.Provider value={layout}>
      <div
        {...rest}
        ref={attach}
        {...{ [TOOLBAR_COMPACT_ATTR]: compact ? "" : undefined }}
        className={`${RESPONSIVE_TOOLBAR_BASE_CLASS} ${mode} ${className ?? ""}`}
      >
        {children}
      </div>
    </ToolbarLayoutContext.Provider>
  );
}

/**
 * 工具条按钮上的文字：完整模式正常显示且不折行，收起模式视觉上隐藏、读屏仍能读到。
 * 不在工具条里时就是一段不折行的文字。始终渲染同一个节点，只换 class（见 useCompactToolbar 的约定）。
 */
export function ToolbarLabel({ children }: { children: ReactNode }) {
  const compact = useToolbarCompact();
  return (
    <span className={compact ? TOOLBAR_LABEL_COMPACT_CLASS : TOOLBAR_LABEL_CLASS}>{children}</span>
  );
}
