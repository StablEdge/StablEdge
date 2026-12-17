// @vitest-environment jsdom

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginWorkerPermissionGrant, WorkerPluginRecord } from "../../platform/pluginWorkers";

const listWorkerPermissionGrants = vi.hoisted(() =>
  vi.fn<(pluginId?: string | null) => Promise<PluginWorkerPermissionGrant[]>>(),
);

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../../platform/pluginWorkers", () => ({ listWorkerPermissionGrants }));

import { WorkerBindingList } from "./WorkerBindingList";

const plugin = {
  plugin_id: "demo",
  version: "1.0.0",
  status: "enabled",
  manifest: {
    id: "demo",
    name: "Demo",
    version: "1.0.0",
    workers: [{ id: "w1", isolation: "process", activation: "lazy" }],
    requested_permissions: [
      { permission: "agent.events", worker: "w1" },
      { permission: "storage.kv", worker: "w1" },
    ],
  },
} as unknown as WorkerPluginRecord;

beforeEach(() => {
  listWorkerPermissionGrants.mockReset();
  listWorkerPermissionGrants.mockResolvedValue([]);
});

function renderList() {
  const onPolicyGrant = vi.fn();
  const onPolicyRevoke = vi.fn();
  render(
    <WorkerBindingList
      plugins={[plugin]}
      runtime={[]}
      installedServiceIds={new Set()}
      busy={null}
      onPermissionGrant={vi.fn()}
      onPermissionRevoke={vi.fn()}
      onPolicyGrant={onPolicyGrant}
      onPolicyRevoke={onPolicyRevoke}
    />,
  );
  return { onPolicyGrant, onPolicyRevoke };
}

describe("WorkerBindingList", () => {
  it("offers granting and revoking unrestricted in every build", () => {
    const { onPolicyGrant, onPolicyRevoke } = renderList();
    const pending = { pluginId: "demo", workerId: "w1", policy: "unrestricted" };

    const grant = screen.getByRole("button", { name: "pluginWorkers.policy.unrestricted" });
    expect(grant).toHaveProperty("disabled", false);
    fireEvent.click(grant);
    expect(onPolicyGrant).toHaveBeenCalledWith(pending);

    fireEvent.click(
      screen.getByRole("button", {
        name: "pluginWorkers.disable pluginWorkers.policy.unrestricted",
      }),
    );
    expect(onPolicyRevoke).toHaveBeenCalledWith(pending);
  });

  it("marks grants from before 7c as needing re-confirmation (Q-169)", async () => {
    listWorkerPermissionGrants.mockResolvedValue([
      { plugin_id: "demo", worker_id: "w1", permission: "agent.events", needs_reconfirm: true },
      { plugin_id: "demo", worker_id: "w1", permission: "storage.kv", needs_reconfirm: false },
    ]);
    renderList();

    const badge = await screen.findByText("pluginWorkers.permission.needsReconfirm");
    expect(badge.getAttribute("title")).toBe("pluginWorkers.permission.needsReconfirmHint");
    expect(badge.closest("button")?.getAttribute("title")).toBe("agent.events");
    expect(screen.getAllByText("pluginWorkers.permission.needsReconfirm")).toHaveLength(1);
  });

  it("shows no mark when the grant list cannot be read", async () => {
    listWorkerPermissionGrants.mockRejectedValue(new Error("PLUGIN_WORKER_DB"));
    renderList();

    await vi.waitFor(() => expect(listWorkerPermissionGrants).toHaveBeenCalled());
    expect(screen.queryByText("pluginWorkers.permission.needsReconfirm")).toBeNull();
  });
});
