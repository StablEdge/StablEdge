import { Component, type ErrorInfo, type ReactNode } from "react";

/**
 * 根级错误边界：挂在 `main.tsx` 的 React 根上，是整棵树的最后一道防线。
 *
 * 背景（2026-07 白屏排查）：`WindowErrorBoundary` 只覆盖 `AppLayout` 主
 * 内容区；标题栏 / 侧栏 / 启动门禁页（Login / Onboarding / Sidecar 失败页）
 * / 各类 Modal 的 render 异常会一路冒泡到根，React 18 会卸载整棵树，
 * 用户看到的就是"整应用白屏"。本组件兜住这类异常并给出可恢复 UI。
 *
 * 设计约束（与 `WindowErrorBoundary` 刻意不同）：
 * - **零依赖 fallback**：不用 i18n（根部异常时 i18n 可能尚未初始化）、
 *   不用 Tailwind 语义色（主题变量可能未注入），全部内联样式，保证
 *   fallback 自身不可能再抛错。
 * - 日志走 `console.error` 直出（不经 `logger` 的 redaction 链，避免
 *   引入额外失败面）；错误文本本身展示给用户便于截图上报。
 * - "重新加载"做整窗 reload（根都崩了，局部重试意义有限）；
 *   "重试渲染"保留轻量路径，清空错误态重挂子树。
 */
export class RootErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; error: Error | null }
> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[root-error-boundary] uncaught render error", error, info.componentStack);
  }

  private reset = () => {
    this.setState({ hasError: false, error: null });
  };

  private reload = () => {
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) return this.props.children;

    const message = this.state.error?.message ?? "Unknown render error";
    return (
      <div
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#18181b",
          color: "#e4e4e7",
          fontFamily: "system-ui, -apple-system, 'Segoe UI', sans-serif",
          padding: 24,
        }}
      >
        <div style={{ maxWidth: 420, textAlign: "center" }}>
          <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 8 }}>
            界面渲染出错 / Render error
          </div>
          <div
            style={{
              fontSize: 12,
              color: "#a1a1aa",
              marginBottom: 20,
              wordBreak: "break-word",
              maxHeight: 120,
              overflow: "auto",
            }}
          >
            {message}
          </div>
          <div style={{ display: "flex", gap: 12, justifyContent: "center" }}>
            <button
              onClick={this.reload}
              style={{
                padding: "8px 16px",
                fontSize: 13,
                borderRadius: 8,
                border: "none",
                background: "#3b82f6",
                color: "#fff",
                cursor: "pointer",
              }}
            >
              重新加载
            </button>
            <button
              onClick={this.reset}
              style={{
                padding: "8px 16px",
                fontSize: 13,
                borderRadius: 8,
                border: "1px solid #3f3f46",
                background: "transparent",
                color: "#e4e4e7",
                cursor: "pointer",
              }}
            >
              重试渲染
            </button>
          </div>
        </div>
      </div>
    );
  }
}
