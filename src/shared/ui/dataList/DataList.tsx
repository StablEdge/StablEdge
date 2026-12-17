import type { HTMLAttributes, ReactNode } from "react";
import { DATA_LIST_CLASS } from "./dataListConstants";

export type DataListProps = Omit<HTMLAttributes<HTMLUListElement>, "children" | "className"> & {
  children: ReactNode;
  /** 追加到外壳上的类名（如外边距）。 */
  className?: string;
};

/** 通用列表外壳：放若干 `DataListRow`。其余属性（aria-*、data-*）透传到 `<ul>`。 */
export function DataList({ children, className, ...rest }: DataListProps) {
  return (
    <ul {...rest} className={className ? `${DATA_LIST_CLASS} ${className}` : DATA_LIST_CLASS}>
      {children}
    </ul>
  );
}
