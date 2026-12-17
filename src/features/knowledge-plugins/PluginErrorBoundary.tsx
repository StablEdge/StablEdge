import { Component, type ErrorInfo, type ReactNode } from "react";
import { tKb } from "../../i18n/t";

export class PluginErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean; errorId: string }
> {
  state = { failed: false, errorId: "" };

  static getDerivedStateFromError() {
    return { failed: true, errorId: crypto.randomUUID() };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[knowledge-plugin-boundary]", this.state.errorId, error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="p-4 rounded-lg border border-border text-sm text-fg-muted">
        <p>{tKb("plugins.boundary.unavailable", { errorId: this.state.errorId })}</p>
        <button
          className="mt-2 px-3 py-1.5 rounded-md bg-brand-500 text-on-accent"
          onClick={() => this.setState({ failed: false, errorId: "" })}
        >
          {tKb("plugins.boundary.retry")}
        </button>
      </div>
    );
  }
}
