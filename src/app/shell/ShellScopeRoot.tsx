import { useEffect, type ReactNode } from "react";
import { SHELL_ROOT_ATTR, checkShellRootStrays } from "./shellScopeKeys";

/**
 * 主壳独立容器：`display: contents` 不参与布局，只把整棵子树收进一个 DOM 节点，
 * 换作用域时 React 只需移除这一个节点，不会把扁平的 titlebar / 主区 / 状态栏散落在 `#root`。
 * 它随外层带作用域 key（见 `scopeKey`）的 `AppShellContent` 整体重建；每次挂载后做一次残留自检。
 */
export function ShellScopeRoot({ children }: { children: ReactNode }) {
  useEffect(() => {
    checkShellRootStrays();
  }, []);
  return (
    <div {...{ [SHELL_ROOT_ATTR]: "" }} className="contents">
      {children}
    </div>
  );
}
