import { OverlayShell, type OverlayShellProps } from "./OverlayShell";

export type DropdownShellProps = OverlayShellProps;

/** 无样式下拉壳；默认从 trigger 左下方展开。 */
export function DropdownShell(props: DropdownShellProps) {
  return <OverlayShell placement="bottom-start" role="listbox" {...props} />;
}
