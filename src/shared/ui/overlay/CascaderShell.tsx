import { OverlayShell, type OverlayShellProps } from "./OverlayShell";

export type CascaderShellProps = OverlayShellProps;

/** 无样式多列级联壳；调用方负责列布局与全部视觉 token。 */
export function CascaderShell(props: CascaderShellProps) {
  return <OverlayShell placement="bottom-start" role="dialog" {...props} />;
}
