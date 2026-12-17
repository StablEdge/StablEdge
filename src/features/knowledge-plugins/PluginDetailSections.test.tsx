/**
 * 插件详情改版（用户 12-02）：普通用户只看到「是否允许这个插件操作这台电脑」，
 * Worker、策略名只在默认收起的「技术信息」里；多个本电脑模式 Worker 合成一条、一起授权。
 * 取代原 PluginContents.test 的用例。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { PluginDetailModal } from "./PluginDetailModal";
import { PLUGIN_LAUNCH_WINDOW_HINT_KEY } from "./PluginInstallLocations";

const listWorkerPolicyGrants = vi.hoisted(() => vi.fn());
const grantWorkerPolicy = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../../platform/pluginWorkers", () => ({
  listWorkerPolicyGrants,
  grantWorkerPolicy,
  listResidentPlugins: () => Promise.resolve([]),
  setPluginResident: () => Promise.resolve([]),
}));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock("./PluginIcon", () => ({ PluginIcon: () => null }));
vi.mock("./api", () => ({
  listPluginHostPermissions: vi.fn(async () => []),
  listPluginWorkspacePermissions: vi.fn(async () => []),
  setPluginHostPermission: vi.fn(async () => []),
  setPluginWorkspacePermission: vi.fn(async () => []),
}));

function plugin(overrides: Partial<KnowledgePlugin> = {}): KnowledgePlugin {
  return {
    pluginId: "com.example.pc",
    name: "PC",
    pluginType: "utility",
    hasIcon: false,
    languageLabels: [],
    version: "1.0.0",
    status: "enabled",
    source: "developer",
    capabilities: [],
    grantedPermissions: [],
    optionalWorkspacePermissions: [],
    optionalHostPermissions: [],
    hostPermissions: [],
    hasBackgroundTasks: false,
    workspaceIds: [],
    hasWorkspaces: false,
    hasKnowledgeProviders: false,
    hasSkills: true,
    workers: [{ id: "main", isolation: "sandboxed_plugin", executionPolicy: "trusted" }],
    ...overrides,
  };
}

const LOCAL_WORKERS: KnowledgePlugin["workers"] = [
  { id: "main", isolation: "dev_unrestricted", executionPolicy: "sandbox" },
  { id: "helper", isolation: "dev_unrestricted", executionPolicy: "sandbox" },
];

function renderDetail(value: KnowledgePlugin) {
  return render(
    <PluginDetailModal
      plugin={value}
      busy={null}
      onClose={vi.fn()}
      onPermissionsChanged={vi.fn(async () => undefined)}
    />,
  );
}

describe("PluginDetailModal sections", () => {
  beforeEach(() => {
    listWorkerPolicyGrants
      .mockReset()
      .mockResolvedValue([{ worker_id: "main", policy: "trusted" }]);
    grantWorkerPolicy.mockClear();
  });

  it("keeps internal ids out of the header and lists them only under technical details", async () => {
    renderDetail(plugin({ publisher: "Example Inc." }));
    expect(screen.getByTestId("plugin-detail-meta")).toHaveTextContent("Example Inc. · v1.0.0");
    expect(screen.getByTestId("plugin-detail-meta")).not.toHaveTextContent("com.example.pc");
    expect(screen.getByTestId("plugin-ability-skills")).toHaveAttribute(
      "aria-label",
      "plugins.detail.ability.skills",
    );
    const tech = screen.getByTestId("plugin-tech-info");
    expect(tech).not.toHaveAttribute("open");
    expect(tech).toHaveTextContent("plugin.com.example.pc");
    expect(tech).toHaveTextContent("main · trusted");
    expect(await screen.findByText("plugins.detail.tech.granted")).toBeInTheDocument();
    // 只有 trusted Worker 的插件不显示「操作这台电脑」。
    expect(screen.queryByTestId("plugin-local-access")).not.toBeInTheDocument();
  });

  it("revokes trusted directly but asks before granting it again", async () => {
    const { unmount } = renderDetail(plugin());
    fireEvent.click(await screen.findByRole("button", { name: "plugins.contents.revoke" }));
    await waitFor(() =>
      expect(grantWorkerPolicy).toHaveBeenCalledWith("com.example.pc", "main", "trusted", false),
    );
    unmount();

    listWorkerPolicyGrants.mockResolvedValue([]);
    grantWorkerPolicy.mockClear();
    renderDetail(plugin({ pluginId: "com.example.other" }));
    fireEvent.click(await screen.findByRole("button", { name: "plugins.contents.grant" }));
    expect(grantWorkerPolicy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: /trustedAcknowledgement/ }));
    fireEvent.click(screen.getByRole("button", { name: "pluginWorkers.policy.grant" }));
    await waitFor(() =>
      expect(grantWorkerPolicy).toHaveBeenCalledWith("com.example.other", "main", "trusted", true),
    );
  });

  it("merges every local worker into one allow switch and grants them together", async () => {
    listWorkerPolicyGrants.mockResolvedValue([]);
    renderDetail(plugin({ workers: LOCAL_WORKERS }));
    const section = await screen.findByTestId("plugin-local-access");
    expect(section).toHaveTextContent("plugins.detail.localAccess.notAllowed");
    expect(section).not.toHaveTextContent("main");

    fireEvent.click(
      await screen.findByRole("button", { name: "plugins.detail.localAccess.allow" }),
    );
    expect(screen.getByText("pluginWorkers.policy.unrestrictedTitleNamed")).toBeInTheDocument();
    expect(grantWorkerPolicy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: /unrestrictedAcknowledgementPlugin/ }));
    listWorkerPolicyGrants.mockResolvedValue([
      { worker_id: "main", policy: "unrestricted" },
      { worker_id: "helper", policy: "unrestricted" },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "pluginWorkers.policy.grantAndRun" }));
    await waitFor(() => expect(grantWorkerPolicy).toHaveBeenCalledTimes(2));
    expect(grantWorkerPolicy).toHaveBeenCalledWith("com.example.pc", "main", "unrestricted", true);
    expect(grantWorkerPolicy).toHaveBeenCalledWith(
      "com.example.pc",
      "helper",
      "unrestricted",
      true,
    );
    expect(await screen.findByText("plugins.detail.localAccess.allowed")).toBeInTheDocument();
  });

  it("counts as allowed only when every local worker is granted, and revokes them all", async () => {
    listWorkerPolicyGrants.mockResolvedValue([{ worker_id: "main", policy: "unrestricted" }]);
    const { unmount } = renderDetail(plugin({ workers: LOCAL_WORKERS }));
    expect(
      await screen.findByRole("button", { name: "plugins.detail.localAccess.allow" }),
    ).toBeInTheDocument();
    unmount();

    listWorkerPolicyGrants.mockResolvedValue([
      { worker_id: "main", policy: "unrestricted" },
      { worker_id: "helper", policy: "unrestricted" },
    ]);
    renderDetail(plugin({ workers: LOCAL_WORKERS }));
    fireEvent.click(
      await screen.findByRole("button", { name: "plugins.detail.localAccess.revoke" }),
    );
    await waitFor(() => expect(grantWorkerPolicy).toHaveBeenCalledTimes(2));
    expect(grantWorkerPolicy).toHaveBeenCalledWith(
      "com.example.pc",
      "helper",
      "unrestricted",
      false,
    );
  });

  it("shows the launch-window line only for plugins whose workspace opens as a window", () => {
    const { unmount } = renderDetail(
      plugin({
        workers: [],
        workspaceIds: ["float_ui"],
        hasWorkspaces: true,
        launchWindowWorkspaceIds: ["float_ui"],
      }),
    );
    expect(screen.getByTestId("plugin-ability-launch-window")).toHaveAttribute(
      "aria-label",
      PLUGIN_LAUNCH_WINDOW_HINT_KEY,
    );
    unmount();
    renderDetail(plugin({ workers: [], workspaceIds: ["main"], hasWorkspaces: true }));
    expect(screen.queryByTestId("plugin-ability-launch-window")).not.toBeInTheDocument();
    expect(screen.getByTestId("plugin-ability-workspace")).toBeInTheDocument();
  });

  it("adds a starter-card icon, and shows the icon row even with only starter cards", () => {
    renderDetail(
      plugin({ hasSkills: false, workers: [], starterCards: { count: 3, dynamic: true } }),
    );
    expect(screen.getByTestId("plugin-ability-starter-cards")).toHaveAttribute(
      "aria-label",
      "plugins.starterCards.dynamic",
    );
    expect(screen.queryByTestId("plugin-ability-skills")).not.toBeInTheDocument();
  });

  it("puts abilities under the close button and in the meta line, never as a body section", () => {
    const { unmount } = renderDetail(plugin({ hasBackgroundTasks: true }));
    const wide = screen.getByTestId("plugin-ability");
    const narrow = screen.getByTestId("plugin-ability-inline");
    expect(wide).toHaveAttribute("aria-label", "plugins.detail.section.abilities");
    expect(wide.className).toContain("@2xl:flex");
    expect(narrow.className).toContain("@2xl:hidden");
    expect(wide.previousElementSibling).toHaveAccessibleName("detail.close");
    const inlineBackground = screen.getByTestId("plugin-ability-inline-background");
    expect(inlineBackground).toHaveAttribute("aria-label", "plugins.detail.ability.background");
    // 悬停提示走应用统一的轻提示，不再用原生 title；聚焦时立即出现。
    expect(inlineBackground).not.toHaveAttribute("title");
    fireEvent.focus(inlineBackground);
    expect(screen.getByRole("tooltip")).toHaveTextContent("plugins.detail.ability.background");
    fireEvent.blur(inlineBackground);
    expect(screen.queryByText("plugins.detail.section.abilities")).not.toBeInTheDocument();
    unmount();

    renderDetail(plugin({ hasSkills: false, workers: [] }));
    expect(screen.queryByTestId("plugin-ability")).not.toBeInTheDocument();
    expect(screen.queryByTestId("plugin-ability-inline")).not.toBeInTheDocument();
  });

  it("lists required permissions as rows and hides the section when there are none", async () => {
    const { unmount } = renderDetail(plugin({ workers: [], capabilities: ["net.local"] }));
    const section = screen.getByTestId("plugin-permissions");
    expect(section).toHaveTextContent("plugins.permission.net_local");
    expect(section).toHaveTextContent("plugins.install.locations.risk.netLocal");
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    unmount();
    // 非敏感权限也有一句大白话说明。
    const second = renderDetail(plugin({ workers: [], capabilities: ["storage.kv"] }));
    expect(screen.getByTestId("plugin-permissions")).toHaveTextContent(
      "plugins.permissionHint.storage_kv",
    );
    second.unmount();
    renderDetail(plugin({ workers: [] }));
    expect(screen.queryByTestId("plugin-permissions")).not.toBeInTheDocument();
  });
});
