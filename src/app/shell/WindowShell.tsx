import { Component, type ErrorInfo, type ReactNode } from "react";
import { logger } from "../../platform/log";
import { tNs } from "../../i18n/t";

/**
 * 窗口级错误边界：捕获子树未处理的渲染异常，避免单个窗口因一处渲染
 * 失败整片白屏；输出 fallback 与"重试渲染"按钮，不上报远端，不发事件。
 *
 * P6-7：从局部组件错误边界（例如 `MarkdownErrorBoundary`）抽出"窗口级"
 * 通用边界；不新增事件语义，仅承接现有失败展示模式。
 *
 * P6 评审深修：按钮只清空错误状态尝试重新渲染（不会刷新整个窗口），
 * 文案与行为对齐为"重试渲染"，避免用户误解为整窗 reload。
 */
export class WindowErrorBoundary extends Component<
  { fallback?: ReactNode; children: ReactNode },
  { hasError: boolean; error: Error | null }
> {
  constructor(props: { fallback?: ReactNode; children: ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    logger.error("[window-shell] uncaught render error", error, info.componentStack);
  }

  reset = () => {
    this.setState({ hasError: false, error: null });
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) return this.props.fallback;
      return (
        <div className="min-h-screen flex items-center justify-center bg-app">
          <div className="flex flex-col items-center gap-4 max-w-md text-center px-6">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-danger-soft">
              <span className="text-danger text-title">!</span>
            </div>
            <div className="space-y-1">
              <p className="text-body font-medium text-fg-secondary">
                {tNs("shell", "windowError.title")}
              </p>
              <p className="text-caption text-fg-muted break-words">
                {this.state.error?.message ?? tNs("shell", "windowError.unknown")}
              </p>
            </div>
            <button
              onClick={this.reset}
              className="px-4 py-2 text-body bg-brand-500 text-on-accent rounded-lg hover:bg-brand-600 transition-colors"
            >
              {tNs("shell", "windowError.retry")}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

/**
 * 子窗口外壳：统一的顶层容器（高度 / 背景 / 列布局）+ 错误边界。
 *
 * 保证不同子窗口复用相同壳；不引入 sidecar 状态机语义或新事件订阅。
 *
 * 用法：
 * ```tsx
 * <WindowShell>
 *   <CustomTitlebar variant="solid">...</CustomTitlebar>
 *   <main>...</main>
 * </WindowShell>
 * ```
 */
export function WindowShell({
  children,
  className,
  fallback,
}: {
  children: ReactNode;
  /** 追加到顶层容器 className 末尾；不覆盖默认 layout。 */
  className?: string;
  /** 错误边界自定义 fallback；缺省使用窗口级"重试渲染"提示（仅清空错误状态、重新挂载子树，不刷新整窗）。 */
  fallback?: ReactNode;
}) {
  const cls = ["h-screen flex flex-col bg-app text-fg-secondary", className ?? ""]
    .filter(Boolean)
    .join(" ");
  return (
    <WindowErrorBoundary fallback={fallback}>
      <div className={cls}>{children}</div>
    </WindowErrorBoundary>
  );
}
