/**
 * 连接点（unslop 稿 11-07 的签名细节）：一颗 8 见方的小圆点，全页只有它表达连通状态。
 *
 * 叠在渠道图标块右下角时外面描一圈卡片底色，看起来像从图标上「抠」出来；侧栏「远端控制」
 * 的红点、页头「接收中」的蓝点也是这一颗，只是不叠在图标上。
 */
import type { ReactNode } from "react";
import type { ConnectionDotState } from "./accountTone";
import { connectionDotClass } from "./connectionDotStyles";

export function ConnectionDot({
  state,
  label,
  overlay = false,
  className = "",
}: {
  state: ConnectionDotState;
  /** 悬停说明（「连通 / 没配完 / 断开」）；不给时对读屏隐藏。 */
  label?: string;
  overlay?: boolean;
  className?: string;
}) {
  return (
    <span
      data-connection-dot={state}
      title={label}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? "img" : undefined}
      className={`${connectionDotClass(state, overlay)}${className ? ` ${className}` : ""}`}
    />
  );
}

/** 图标块 + 角上的连接点：图标块本身 `overflow-hidden`，点要放在外面这层上才不被裁掉。 */
export function IconWithDot({
  children,
  state,
  label,
}: {
  children: ReactNode;
  state: ConnectionDotState | null;
  label?: string;
}) {
  return (
    <span className="relative inline-flex shrink-0">
      {children}
      {state && <ConnectionDot state={state} label={label} overlay />}
    </span>
  );
}
