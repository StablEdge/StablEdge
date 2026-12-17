import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginWorkspaceSession } from "../../generated/commands";
import { pluginLeafId } from "../../stores/workspaceLayoutTree";
import {
  type AvailablePluginWorkspace,
  type PluginWorkspaceEntry,
  usePluginWorkspaceStore,
} from "./pluginWorkspaceStore";

const openPluginWorkspace = vi.fn<() => Promise<PluginWorkspaceSession>>();
const closePluginWorkspace = vi.fn<() => Promise<void>>();

vi.mock("../../platform/pluginWorkspace", () => ({
  listPluginRecords: vi.fn(() => Promise.resolve([])),
  openPluginWorkspace: (...args: unknown[]) => openPluginWorkspace(...(args as [])),
  closePluginWorkspace: (...args: unknown[]) => closePluginWorkspace(...(args as [])),
}));

const LEAF = pluginLeafId("com.example.surface", "main");
const DEFINITION = {
  pluginId: "com.example.surface",
  pluginVersion: "1.0.0",
  pluginName: "Surface",
  pluginDisplayName: null,
  i18n: null,
  hasIcon: false,
  capabilities: ["ui.workspace"],
  agentIntegration: null,
  workers: [],
  requestedPermissions: [],
  requiredServices: [],
  workspace: {
    id: "main",
    title: "Surface",
    entrypoint: "payload/ui/index.html",
    bridge_version: "1.0",
    default_placement: "replace_editor",
    allowed_placements: ["replace_editor"],
    connect: [],
    capture_providers: [],
  },
} as AvailablePluginWorkspace;

function entry(instanceId = "expired-instance"): PluginWorkspaceEntry {
  return {
    session: {
      plugin_id: DEFINITION.pluginId,
      workspace_id: DEFINITION.workspace.id,
      instance_id: instanceId,
      nonce: "nonce",
      placement: "replace_editor",
      title: "Surface",
      url: "http://127.0.0.1/plugin",
      expires_at: 1,
    },
    definition: DEFINITION,
    titleOverride: null,
    dirty: false,
    snapshotVersion: 4,
  };
}

describe("plugin workspace visible recovery", () => {
  beforeEach(() => {
    openPluginWorkspace.mockReset();
    closePluginWorkspace.mockReset().mockResolvedValue();
    usePluginWorkspaceStore.setState({
      sessions: { [LEAF]: entry() },
      recoveries: {},
      focusedLeafId: LEAF,
      bindingDisabled: { [LEAF]: true },
      available: [DEFINITION],
      loading: false,
      error: null,
    });
  });

  it("preserves the leaf and exposes a retry state when a session expires", () => {
    usePluginWorkspaceStore
      .getState()
      .markUnavailable(
        LEAF,
        "session_expired",
        new Error("[PLUGIN_WORKSPACE_SESSION_EXPIRED] expired"),
      );

    const state = usePluginWorkspaceStore.getState();
    expect(state.sessions[LEAF]).toBeUndefined();
    expect(state.recoveries[LEAF]).toMatchObject({
      state: "failed",
      reason: "session_expired",
      attempts: 0,
    });
    expect(state.bindingDisabled[LEAF]).toBeUndefined();
    expect(closePluginWorkspace).toHaveBeenCalledWith("expired-instance");
  });

  it("replaces the failed state with a fresh session after retry", async () => {
    usePluginWorkspaceStore
      .getState()
      .markUnavailable(LEAF, "session_expired", new Error("expired"));
    openPluginWorkspace.mockResolvedValue({
      ...entry("fresh-instance").session,
      expires_at: 2,
    });

    await expect(usePluginWorkspaceStore.getState().retry(LEAF)).resolves.toBe(true);

    const state = usePluginWorkspaceStore.getState();
    expect(state.recoveries[LEAF]).toBeUndefined();
    expect(state.sessions[LEAF]?.session.instance_id).toBe("fresh-instance");
    expect(state.sessions[LEAF]?.snapshotVersion).toBeNull();
  });

  it("keeps the retry panel visible when reopening fails", async () => {
    usePluginWorkspaceStore
      .getState()
      .markUnavailable(LEAF, "session_expired", new Error("expired"));
    openPluginWorkspace.mockRejectedValue(new Error("host unavailable"));

    await expect(usePluginWorkspaceStore.getState().retry(LEAF)).resolves.toBe(false);

    expect(usePluginWorkspaceStore.getState().recoveries[LEAF]).toMatchObject({
      state: "failed",
      attempts: 1,
      message: "host unavailable",
    });
  });

  it("does not resurrect a surface closed while retry is pending", async () => {
    usePluginWorkspaceStore
      .getState()
      .markUnavailable(LEAF, "session_expired", new Error("expired"));
    let resolveOpen!: (session: PluginWorkspaceSession) => void;
    openPluginWorkspace.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveOpen = resolve;
        }),
    );

    const retrying = usePluginWorkspaceStore.getState().retry(LEAF);
    await usePluginWorkspaceStore.getState().close(LEAF);
    resolveOpen({ ...entry("late-instance").session, expires_at: 2 });

    await expect(retrying).resolves.toBe(false);
    expect(usePluginWorkspaceStore.getState().sessions[LEAF]).toBeUndefined();
    expect(usePluginWorkspaceStore.getState().recoveries[LEAF]).toBeUndefined();
    expect(closePluginWorkspace).toHaveBeenCalledWith("late-instance");
  });
});
