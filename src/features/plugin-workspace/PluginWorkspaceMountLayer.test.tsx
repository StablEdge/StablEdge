import { render, waitFor } from "@testing-library/react";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PluginWorkspaceLayoutSlot, PluginWorkspaceMountLayer } from "./PluginWorkspaceMountLayer";
import { getPluginWorkspaceSlot, setPluginWorkspaceSlot } from "./pluginWorkspaceSlotRegistry";
import { usePluginWorkspaceStore } from "./pluginWorkspaceStore";
import { pluginLeafId } from "../../stores/workspaceLayoutTree";

const LEAF = pluginLeafId("com.example.metrics", "main");

vi.mock("./PluginWorkspacePane", () => ({
  PluginWorkspacePane: ({ leafId }: { leafId: string }) => (
    <div data-testid="plugin-pane" data-leaf={leafId}>
      <iframe data-testid="plugin-iframe" src="about:blank" title={leafId} />
    </div>
  ),
}));

vi.mock("./PluginWorkspaceBoundary", () => ({
  PluginWorkspaceBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

describe("plugin workspace stable mount", () => {
  beforeEach(() => {
    setPluginWorkspaceSlot(LEAF, null);
    usePluginWorkspaceStore.setState({
      sessions: {
        [LEAF]: {
          session: {
            plugin_id: "com.example.metrics",
            workspace_id: "main",
            instance_id: "instance-stable",
            nonce: "nonce",
            placement: "replace_editor",
            title: "Metrics",
            url: "http://127.0.0.1/plugin",
            expires_at: Math.floor(Date.now() / 1000) + 600,
          },
          definition: {
            pluginId: "com.example.metrics",
            pluginVersion: "1.0.0",
            pluginName: "Metrics",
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
              title: "Metrics",
              entrypoint: "payload/ui/index.html",
              bridge_version: "1",
              default_placement: "replace_editor",
              allowed_placements: ["replace_editor"],
              connect: [],
              capture_providers: [],
            },
          },
          titleOverride: null,
          dirty: false,
          snapshotVersion: null,
        },
      },
      recoveries: {},
      focusedLeafId: LEAF,
      bindingDisabled: {},
      available: [],
      loading: false,
      error: null,
    });
  });

  it("never moves the iframe when the layout slot is replaced", async () => {
    const view = render(
      <div>
        <PluginWorkspaceMountLayer />
        <PluginWorkspaceLayoutSlot key="slot-a" leafId={LEAF} />
      </div>,
    );

    const iframe = await waitFor(() => view.getByTestId("plugin-iframe"));
    const firstSlot = getPluginWorkspaceSlot(LEAF);
    const firstParent = iframe.parentElement;
    // 面板活在浮层里，槽位只是量位置用的占位。
    expect(firstSlot?.contains(iframe)).toBe(false);

    await act(async () => {
      view.rerender(
        <div>
          <PluginWorkspaceMountLayer />
          <PluginWorkspaceLayoutSlot key="slot-b" leafId={LEAF} />
        </div>,
      );
    });

    const sameIframe = await waitFor(() => view.getByTestId("plugin-iframe"));
    expect(getPluginWorkspaceSlot(LEAF)).not.toBe(firstSlot);
    expect(sameIframe).toBe(iframe);
    // 换过父节点就等于重新加载，这里要求整条祖先链纹丝不动。
    expect(sameIframe.parentElement).toBe(firstParent);
  });

  it("hides the pane but keeps it mounted while no slot is registered", async () => {
    const view = render(
      <div>
        <PluginWorkspaceMountLayer />
        <PluginWorkspaceLayoutSlot leafId={LEAF} />
      </div>,
    );
    const iframe = await waitFor(() => view.getByTestId("plugin-iframe"));
    const pane = view.container.querySelector<HTMLElement>(
      `[data-plugin-workspace-pane="${LEAF}"]`,
    );
    expect(pane?.style.display).toBe("");

    await act(async () => {
      setPluginWorkspaceSlot(LEAF, null);
    });

    expect(pane?.style.display).toBe("none");
    expect(view.getByTestId("plugin-iframe")).toBe(iframe);
  });

  it("renders a visible recovery panel while preserving the layout slot", async () => {
    const definition = usePluginWorkspaceStore.getState().sessions[LEAF]?.definition;
    expect(definition).toBeDefined();
    usePluginWorkspaceStore.setState({
      sessions: {},
      recoveries: {
        [LEAF]: {
          definition: definition!,
          state: "failed",
          reason: "session_expired",
          message: "session expired",
          attempts: 0,
          failedAt: Date.now(),
        },
      },
    });

    const view = render(
      <div>
        <PluginWorkspaceMountLayer />
        <PluginWorkspaceLayoutSlot leafId={LEAF} />
      </div>,
    );

    await waitFor(() =>
      expect(
        view.container.querySelector(`[data-plugin-workspace-recovery="${LEAF}"]`),
      ).not.toBeNull(),
    );
    expect(view.queryByTestId("plugin-iframe")).toBeNull();
    expect(getPluginWorkspaceSlot(LEAF)).not.toBeNull();
  });
});
