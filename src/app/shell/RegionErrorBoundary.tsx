import { Component, type ErrorInfo, type ReactNode } from "react";
import { logger } from "../../platform/log";
import { REGION_ERROR_LOG_PREFIX, type ErrorRegion } from "./regionErrorConstants";
import { RegionErrorPanel } from "./RegionErrorPanel";

export interface RegionErrorFallbackProps {
  error: Error | null;
  /** 清掉错误状态，重新渲染这一块。 */
  reset: () => void;
}

export interface RegionErrorBoundaryProps {
  /** 分区名，只进日志。 */
  region: ErrorRegion;
  /** 任一项变化（Object.is 比较）时自动清掉错误状态，例如切页、切对话。 */
  resetKeys?: readonly unknown[];
  /**
   * 出错后显示什么：
   * - 不传：默认小面板（标题、错误信息、「重试」），只占这一块；
   * - `silent`：什么都不渲染，用于和当前页面无关的后台宿主、透明窗口；
   * - 函数：自己画（例如带「回到聊天」的主页面面板）。
   */
  fallback?: "silent" | ((props: RegionErrorFallbackProps) => ReactNode);
  /** 出错时额外做的事（例如透明窗口自动关窗、把持久化的当前页改回聊天）。不得抛错。 */
  onError?: (error: Error) => void;
  children?: ReactNode;
}

interface RegionErrorBoundaryState {
  error: Error | null;
}

function keysChanged(prev: readonly unknown[] | undefined, next: readonly unknown[] | undefined) {
  if (prev === next) return false;
  if (!prev || !next || prev.length !== next.length) return true;
  return prev.some((value, index) => !Object.is(value, next[index]));
}

/**
 * 分区错误边界：把一处渲染异常挡在出错的那一块里，不再一路冒到根上把整窗换成错误页。
 *
 * 和 `WindowErrorBoundary`（整窗）、`RootErrorBoundary`（根）的分工：主窗口按区域各挂一道，
 * 标题栏、侧栏、对话区、主页面区、对话框宿主、后台宿主、独立窗口各自出错各自降级。
 * 卸载期抛出的异常照样冒到外层，所以外层边界不能撤。
 */
export class RegionErrorBoundary extends Component<
  RegionErrorBoundaryProps,
  RegionErrorBoundaryState
> {
  state: RegionErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): RegionErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    logger.error(
      `${REGION_ERROR_LOG_PREFIX} ${this.props.region} uncaught render error`,
      error,
      info.componentStack,
    );
    try {
      this.props.onError?.(error);
    } catch (hookError: unknown) {
      logger.warn(`${REGION_ERROR_LOG_PREFIX} ${this.props.region} onError failed`, hookError);
    }
  }

  componentDidUpdate(prevProps: RegionErrorBoundaryProps) {
    if (this.state.error && keysChanged(prevProps.resetKeys, this.props.resetKeys)) {
      this.reset();
    }
  }

  reset = () => {
    this.setState({ error: null });
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children ?? null;
    const { fallback } = this.props;
    if (fallback === "silent") return null;
    if (fallback) return fallback({ error, reset: this.reset });
    return <RegionErrorPanel error={error} onRetry={this.reset} />;
  }
}
