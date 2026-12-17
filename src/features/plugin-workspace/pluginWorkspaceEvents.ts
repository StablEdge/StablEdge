const target = new EventTarget();
const EVENT_NAME = "plugin-workspace-agent-event";

export interface PluginWorkspaceAgentEvent {
  instanceId?: string;
  pluginId: string;
  workspaceId: string;
  event: string;
  payload: unknown;
}

export function emitPluginWorkspaceAgentEvent(event: PluginWorkspaceAgentEvent): void {
  target.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: event }));
}

export function listenPluginWorkspaceAgentEvent(
  listener: (event: PluginWorkspaceAgentEvent) => void,
): () => void {
  const handler = (event: Event) =>
    listener((event as CustomEvent<PluginWorkspaceAgentEvent>).detail);
  target.addEventListener(EVENT_NAME, handler);
  return () => target.removeEventListener(EVENT_NAME, handler);
}
