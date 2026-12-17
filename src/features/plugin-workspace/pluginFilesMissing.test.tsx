import { fireEvent, render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginWorkspaceSession } from "../../generated/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { useAbilityFocusRequestStore } from "../../stores/abilityFocusRequestStore";
import { useWorkspaceLayoutStore } from "../../stores/workspaceLayoutStore";
import { pluginLeafId } from "../../stores/workspaceLayoutTree";
import { PluginWorkspaceLayoutSlot, PluginWorkspaceMountLayer } from "./PluginWorkspaceMountLayer";
import { usePluginActivationStore } from "./pluginActivationStore";
import { failedRecovery } from "./pluginWorkspaceEntries";
import { type AvailablePluginWorkspace, usePluginWorkspaceStore } from "./pluginWorkspaceStore";

const openPluginWorkspace = vi.fn<() => Promise<PluginWorkspaceSession>>();
const uninstallPlugin = vi.fn<(pluginId: string, purgeData: boolean) => Promise<void>>();

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));
vi.mock("../../platform/pluginWorkspace", () => ({
  listPluginRecords: vi.fn(() => Promise.resolve([])),
  openPluginWorkspace: (...args: unknown[]) => openPluginWorkspace(...(args as [])),
  closePluginWorkspace: vi.fn(() => Promise.resolve()),
}));
vi.mock("../knowledge-plugins/api", () => ({
  uninstallPlugin: (pluginId: string, purgeData: boolean) => uninstallPlugin(pluginId, purgeData),
}));

const PLUGIN_ID = "com.example.broken";
const LEAF = pluginLeafId(PLUGIN_ID, "main");
const DEFINITION = {
  pluginId: PLUGIN_ID,
  pluginVersion: "1.0.0",
  pluginName: "Broken",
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
    title: "Broken",
    entrypoint: "payload/ui/index.html",
    bridge_version: "1.0",
    default_placement: "replace_editor",
    allowed_placements: ["replace_editor"],
    connect: [],
    capture_providers: [],
  },
} as AvailablePluginWorkspace;

const filesMissing = () =>
  new CommandError({
    code: ERROR_CODE.PLUGIN_PACKAGE_FILES_MISSING,
    message: "插件文件缺失或已损坏，请重新安装",
    retryable: false,
  });

describe("plugin package files missing", () => {
  beforeEach(() => {
    openPluginWorkspace.mockReset();
    uninstallPlugin.mockReset().mockResolvedValue();
    useAbilityFocusRequestStore.getState().clearRequest();
    usePluginActivationStore.setState({ loadResident: () => Promise.resolve() });
    useWorkspaceLayoutStore.getState().detachAllPluginLeaves();
    usePluginWorkspaceStore.setState({
      sessions: {},
      recoveries: {},
      focusedLeafId: null,
      bindingDisabled: {},
      available: [DEFINITION],
      loading: false,
      error: null,
    });
  });

  it("opens a recovery panel instead of nothing when the host reports missing files", async () => {
    openPluginWorkspace.mockRejectedValue(filesMissing());

    await expect(usePluginWorkspaceStore.getState().open(DEFINITION)).resolves.toBe(LEAF);

    const state = usePluginWorkspaceStore.getState();
    expect(state.sessions[LEAF]).toBeUndefined();
    expect(state.recoveries[LEAF]).toMatchObject({ reason: "files_missing", state: "failed" });
    expect(state.focusedLeafId).toBe(LEAF);
    expect(state.loading).toBe(false);
    expect(useWorkspaceLayoutStore.getState().pluginLeafIds).toContain(LEAF);
    // 一块就够：布局订阅不能因为新叶子再去开第二次。
    expect(openPluginWorkspace).toHaveBeenCalledTimes(1);
  });

  it("keeps other open failures as before", async () => {
    openPluginWorkspace.mockRejectedValue(new Error("host unavailable"));

    await expect(usePluginWorkspaceStore.getState().open(DEFINITION)).resolves.toBeNull();

    const state = usePluginWorkspaceStore.getState();
    expect(state.recoveries[LEAF]).toBeUndefined();
    expect(state.error).toBe("host unavailable");
  });

  it("switches a recovery to files_missing when a retry finds the files gone", async () => {
    usePluginWorkspaceStore.setState({
      recoveries: { [LEAF]: failedRecovery(DEFINITION, "session_expired", "expired") },
    });
    openPluginWorkspace.mockRejectedValue(filesMissing());

    await expect(usePluginWorkspaceStore.getState().retry(LEAF)).resolves.toBe(false);

    expect(usePluginWorkspaceStore.getState().recoveries[LEAF]).toMatchObject({
      reason: "files_missing",
      attempts: 1,
    });
  });

  it("offers reinstall and a confirmed uninstall that keeps plugin data", async () => {
    usePluginWorkspaceStore.setState({
      recoveries: { [LEAF]: failedRecovery(DEFINITION, "files_missing", filesMissing()) },
    });
    const view = render(
      <div>
        <PluginWorkspaceMountLayer />
        <PluginWorkspaceLayoutSlot leafId={LEAF} />
      </div>,
    );

    await waitFor(() => view.getByText("pluginWorkspace.recovery.filesMissing"));
    expect(view.getByText("pluginWorkspace.recovery.filesMissingHint")).toBeTruthy();
    expect(view.getByText("pluginWorkspace.recovery.retry")).toBeTruthy();

    fireEvent.click(view.getByText("pluginWorkspace.recovery.filesMissingReinstall"));
    expect(useAbilityFocusRequestStore.getState().request).toEqual({
      kind: "plugin",
      id: PLUGIN_ID,
    });

    fireEvent.click(view.getByText("pluginWorkspace.recovery.filesMissingUninstall"));
    expect(uninstallPlugin).not.toHaveBeenCalled();
    fireEvent.click(view.getByText("pluginWorkspace.recovery.filesMissingUninstallConfirm"));

    await waitFor(() =>
      expect(usePluginWorkspaceStore.getState().recoveries[LEAF]).toBeUndefined(),
    );
    expect(uninstallPlugin).toHaveBeenCalledWith(PLUGIN_ID, false);
  });
});
