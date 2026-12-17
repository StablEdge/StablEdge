import type { HTMLAttributes, ReactNode } from "react";
import { dataListCellClass, type DataListCellLayout } from "./dataListCellClass";
import { DATA_LIST_HEADER_CLASS } from "./dataListConstants";

export type DataListCellProps = Omit<HTMLAttributes<HTMLSpanElement>, "children" | "className"> &
  DataListCellLayout & {
    children?: ReactNode;
    /** data-*（如 `data-col`）透传到 `<span>`。 */
    [key: `data-${string}`]: string | undefined;
  };

/** 行里或表头里的一格。其余属性透传到 `<span>`（行主区域可能是按钮，不能放块级元素）。 */
export function DataListCell({
  children,
  width,
  grow,
  align,
  className,
  ...rest
}: DataListCellProps) {
  return (
    <span {...rest} className={dataListCellClass({ width, grow, align, className })}>
      {children}
    </span>
  );
}

export type DataListHeaderProps = Omit<HTMLAttributes<HTMLDivElement>, "children" | "className"> & {
  /** 若干 `DataListCell`，与行里的列一一对应。 */
  children: ReactNode;
  className?: string;
};

/** 表头行：吸顶、与行同列间距。要不要对读屏隐藏由调用方用 aria-hidden 决定。 */
export function DataListHeader({ children, className, ...rest }: DataListHeaderProps) {
  const classes = className ? `${DATA_LIST_HEADER_CLASS} ${className}` : DATA_LIST_HEADER_CLASS;
  return (
    <div {...rest} className={classes}>
      {children}
    </div>
  );
}
