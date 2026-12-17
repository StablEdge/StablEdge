import { Component, type ErrorInfo, type ReactNode } from "react";
import { RotateCcw } from "../../shared/ui/icons";
import { logger } from "../../platform/log";
import { tNs } from "../../i18n/t";

/**
 * 消息列表专用错误边界，用来把渲染异常挡在对话区里。
 *
 * 为什么不能只靠 `WindowErrorBoundary`：那道边界罩的是整个 `ChatWorkspaceShell`，
 * 消息列表里一处异常会连带把编辑器、终端、插件面板一起打成错误页。而消息列表天生
 * 会成批卸载子树（历史轮次折叠、渲染窗口滑动），卸载期抛出的异常又没法被子树内部
 * 的边界接住——那些边界自己也在被卸载——所以必须在列表**外面**留一道。
 *
 * 本组件挂在 `ChatThreadView` 里，不随轮次增删卸载，因此能稳定接住这类异常。
 * `resetKey`（传对话 id）变化时自动复位：一条对话崩了，切到别的对话不用再点重试（A3）。
 */
export class ChatMessageListBoundary extends Component<
  { children: ReactNode; resetKey?: unknown },
  { hasError: boolean }
> {
  state = { hasError: false };

  componentDidUpdate(prevProps: { resetKey?: unknown }) {
    if (this.state.hasError && !Object.is(prevProps.resetKey, this.props.resetKey)) {
      this.retry();
    }
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    logger.error("[chat-message-list] uncaught render error", error, info.componentStack);
  }

  private retry = () => this.setState({ hasError: false });

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-body text-fg-secondary">{tNs("chat", "message.renderError.title")}</p>
        <p className="max-w-md text-caption text-fg-muted">
          {tNs("chat", "message.renderError.desc")}
        </p>
        <button
          type="button"
          onClick={this.retry}
          className="flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-body text-on-accent transition-colors hover:bg-brand-active"
        >
          <RotateCcw size={14} />
          {tNs("chat", "message.renderError.retry")}
        </button>
      </div>
    );
  }
}
