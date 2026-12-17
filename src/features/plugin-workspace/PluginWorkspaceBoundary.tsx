import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle } from "../../shared/ui/icons";
import type { WorkspaceLeafId } from "../../stores/workspaceLayoutTree";
import { usePluginWorkspaceStore } from "./pluginWorkspaceStore";

interface State {
  error: string | null;
}

function PluginWorkspaceErrorFallback({ message }: { message: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-danger">
      <AlertTriangle size={24} />
      <p className="text-body">{message}</p>
    </div>
  );
}

interface Props {
  /** 崩掉时要关掉的那一块；不给则只显示兜底 UI（调用方自行善后）。 */
  leafId?: WorkspaceLeafId;
  children: ReactNode;
}

export class PluginWorkspaceBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error: error.message };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[plugin-workspace] render crashed", error, info.componentStack);
    const { leafId } = this.props;
    if (leafId) usePluginWorkspaceStore.getState().markUnavailable(leafId, "render_failed", error);
  }

  render() {
    if (this.state.error) {
      return <PluginWorkspaceErrorFallback message={this.state.error} />;
    }
    return this.props.children;
  }
}
