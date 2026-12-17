import { render, waitFor } from "@testing-library/react";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import { pluginLeafId, type WorkspaceLeafId } from "../../stores/workspaceLayoutTree";
import { PluginWorkspacePane } from "./PluginWorkspacePane";
import { usePluginWorkspaceStore, type PluginWorkspaceEntry } from "./pluginWorkspaceStore";

const { invokePluginWorker, getPluginWorkerStatus, publishContext, readIdentity } = vi.hoisted(
  () => ({
    invokePluginWorker: vi.fn(),
    getPluginWorkerStatus: vi.fn(),
    publishContext: vi.fn(),
    readIdentity: vi.fn(),
  }),
);

vi.mock("../../platform/pluginWorkers", () => ({
  invokePluginWorker,
  getPluginWorkerStatus,
  cancelPluginWorker: vi.fn(),
}));
vi.mock("../../platform/pluginIdentity", () => ({ readPluginHostIdentity: readIdentity }));
vi.mock("../../platform/pluginWorkspace", () => ({
  closePluginWorkspace: vi.fn(() => Promise.resolve()),
  fetchPluginI18nMessages: vi.fn(() => Promise.resolve({ locale: "zh-CN", messages: {} })),
  ingestPluginWorkspaceDrop: vi.fn(),
  invokePluginAiRuntime: vi.fn(),
  listPluginRecords: vi.fn(() => Promise.resolve([])),
  openPluginWorkspace: vi.fn(),
  publishPluginWorkspaceContext: publishContext,
}));
vi.mock("./usePluginWorkspaceDrop", () => ({
  usePluginWorkspaceDrop: () => ({ dragging: false, over: false }),
}));
vi.mock("../../stores/themeStore", () => ({
  selectIsDark: () => false,
  useThemeStore: (selector: (state: unknown) => unknown) => selector({}),
}));

const PLUGIN = "com.example.metrics";

function entry(instanceId: string, workspaceId: string): PluginWorkspaceEntry {
  return {
    session: {
      plugin_id: PLUGIN,
      workspace_id: workspaceId,
      instance_id: instanceId,
      nonce: `nonce-${instanceId}`,
      placement: "replace_editor",
      title: "Metrics",
      url: `http://127.0.0.1:17641/secure/plugin-ui/token-${instanceId}/index.html`,
      expires_at: Math.floor(Date.now() / 1000) + 600,
    },
    definition: {
      pluginId: PLUGIN,
      pluginVersion: "1.0.0",
      pluginName: "Metrics",
      pluginDisplayName: null,
      i18n: null,
      hasIcon: false,
      capabilities: ["ui.workspace", "agent.context"],
      agentIntegration: null,
      workers: [{ id: "metrics-worker" }] as PluginWorkspaceEntry["definition"]["workers"],
      requestedPermissions: [],
      requiredServices: [],
      workspace: {
        id: workspaceId,
        title: "Metrics",
        entrypoint: "payload/ui/index.html",
        bridge_version: "1.0",
        default_placement: "replace_editor",
        allowed_placements: ["replace_editor"],
        connect: [],
        capture_providers: [],
      },
    },
    titleOverride: null,
    dirty: false,
    snapshotVersion: null,
  };
}

const LEAF_A = pluginLeafId(PLUGIN, "main");
const LEAF_B = pluginLeafId(PLUGIN, "second");

function mountFrame(container: HTMLElement, instanceId: string) {
  const frame = container.querySelector<HTMLIFrameElement>(
    `iframe[data-plugin-surface-instance="${instanceId}"]`,
  );
  if (!frame) throw new Error("iframe missing");
  const posted: Array<Record<string, unknown>> = [];
  const contentWindow = { postMessage: (message: Record<string, unknown>) => posted.push(message) };
  Object.defineProperty(frame, "contentWindow", { configurable: true, get: () => contentWindow });
  return { posted, contentWindow };
}

let sequence = 0;
async function call(
  leafId: WorkspaceLeafId,
  target: { posted: Array<Record<string, unknown>>; contentWindow: object },
  method: string,
  params: Record<string, unknown> = {},
) {
  const session = usePluginWorkspaceStore.getState().sessions[leafId]!.session;
  sequence += 1;
  const requestId = `pane-request-${sequence}`;
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: target.contentWindow as MessageEventSource,
        data: {
          protocol_version: "1.0",
          instance_id: session.instance_id,
          nonce: session.nonce,
          request_id: requestId,
          method,
          params,
        },
      }),
    );
  });
  return waitFor(() => {
    const reply = target.posted.find((message) => message.request_id === requestId);
    if (!reply) throw new Error("no reply");
    return reply as { ok: boolean; result?: Record<string, unknown>; error?: { code: string } };
  });
}

describe("PluginWorkspacePane on PluginSurfaceHost", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    readIdentity.mockResolvedValue({ user_id: "u", tenant_id: "t", device_id: "d" });
    usePluginWorkspaceStore.setState({
      sessions: { [LEAF_A]: entry("instance-a", "main"), [LEAF_B]: entry("instance-b", "second") },
      recoveries: {},
      focusedLeafId: LEAF_A,
      bindingDisabled: {},
    });
  });

  it("answers bridge.ready with the session of its own instance", async () => {
    const view = render(<PluginWorkspacePane leafId={LEAF_A} />);
    const frame = mountFrame(view.container, "instance-a");
    const reply = await call(LEAF_A, frame, PLUGIN_WORKSPACE_METHOD.BRIDGE_READY);
    expect(reply.ok).toBe(true);
    expect(reply.result).toMatchObject({
      plugin_id: PLUGIN,
      workspace_id: "main",
      instance_id: "instance-a",
      granted_permissions: ["ui.workspace", "agent.context"],
      theme: "light",
    });
  });

  it("applies ui.set_title and context.publish to its own leaf only", async () => {
    publishContext.mockResolvedValue({ version: 7 });
    const view = render(
      <div>
        <PluginWorkspacePane leafId={LEAF_A} />
        <PluginWorkspacePane leafId={LEAF_B} />
      </div>,
    );
    const b = mountFrame(view.container, "instance-b");
    await call(LEAF_B, b, PLUGIN_WORKSPACE_METHOD.UI_SET_TITLE, { title: "Renamed" });
    const published = await call(LEAF_B, b, PLUGIN_WORKSPACE_METHOD.CONTEXT_PUBLISH, {
      snapshot: { cpu: 1 },
    });
    expect(published.result).toEqual({ version: 7 });
    expect(publishContext).toHaveBeenCalledWith("instance-b", { cpu: 1 });
    const { sessions } = usePluginWorkspaceStore.getState();
    expect(sessions[LEAF_B]?.titleOverride).toBe("Renamed");
    expect(sessions[LEAF_B]?.snapshotVersion).toBe(7);
    expect(sessions[LEAF_A]?.titleOverride).toBeNull();
    expect(sessions[LEAF_A]?.snapshotVersion).toBeNull();
  });

  it("invokes declared workers with the instance as caller", async () => {
    invokePluginWorker.mockResolvedValue({
      request_id: "r",
      result_json: JSON.stringify({ ok: 1 }),
      duration_ms: 3,
      service_id: null,
    });
    const view = render(<PluginWorkspacePane leafId={LEAF_A} />);
    const frame = mountFrame(view.container, "instance-a");
    const reply = await call(LEAF_A, frame, PLUGIN_WORKSPACE_METHOD.WORKER_INVOKE, {
      worker_id: "metrics-worker",
      operation: "sample",
    });
    expect(reply.result).toMatchObject({ output: { ok: 1 }, duration_ms: 3 });
    expect(invokePluginWorker).toHaveBeenCalledWith(
      expect.objectContaining({
        caller: expect.objectContaining({
          worker_instance_id: "instance-a",
          workspace_id: "main",
        }),
        policy: "sandbox",
      }),
    );
    const denied = await call(LEAF_A, frame, PLUGIN_WORKSPACE_METHOD.WORKER_INVOKE, {
      worker_id: "undeclared",
      operation: "sample",
    });
    expect(denied.error?.code).toBe(PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED);
  });

  it("keeps rejecting unknown methods and capability-gated calls", async () => {
    const view = render(<PluginWorkspacePane leafId={LEAF_A} />);
    const frame = mountFrame(view.container, "instance-a");
    const unknown = await call(LEAF_A, frame, "made.up_method");
    expect(unknown.error?.code).toBe(PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST);
    const events = await call(LEAF_A, frame, PLUGIN_WORKSPACE_METHOD.EVENTS_EMIT, { name: "x" });
    expect(events.error?.code).toBe(PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED);
    const routed = await call(LEAF_A, frame, PLUGIN_WORKSPACE_METHOD.WINDOW_OPEN, {
      window_id: "float",
    });
    expect(routed.error?.code).toBe(PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST);
  });

  it("drops requests from a superseded instance after reconnect", async () => {
    const view = render(<PluginWorkspacePane leafId={LEAF_A} />);
    const old = mountFrame(view.container, "instance-a");
    const oldSession = usePluginWorkspaceStore.getState().sessions[LEAF_A]!.session;
    await act(async () => {
      usePluginWorkspaceStore.setState((state) => ({
        sessions: { ...state.sessions, [LEAF_A]: entry("instance-a2", "main") },
      }));
    });
    expect(
      view.container.querySelector('iframe[data-plugin-surface-instance="instance-a"]'),
    ).toBeNull();
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: old.contentWindow as unknown as MessageEventSource,
          data: {
            protocol_version: "1.0",
            instance_id: oldSession.instance_id,
            nonce: oldSession.nonce,
            request_id: "stale-request",
            method: PLUGIN_WORKSPACE_METHOD.UI_SET_TITLE,
            params: { title: "stale" },
          },
        }),
      );
    });
    expect(old.posted).toHaveLength(0);
    expect(usePluginWorkspaceStore.getState().sessions[LEAF_A]?.titleOverride).toBeNull();
  });
});
