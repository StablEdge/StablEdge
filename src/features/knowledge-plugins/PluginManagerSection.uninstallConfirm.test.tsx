/**
 * 回归：卸载插件必须先经过显式确认对话框，不允许点击即删。
 *
 * 背景 bug：能力页各卸载入口缺少防误触——插件卸载曾用两连 `window.confirm`
 * （第二问"是否保留派生数据"被误读成删除后的提示），技能/全局 Worker 则完全
 * 零确认。修复后统一走 `PreviewConfirmDialog`：本测试锁住"点卸载 ≠ 执行卸载、
 * 确认后才调用、保留数据勾选映射 purge 参数"三个行为。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { PluginManagerSection } from "./PluginManagerSection";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "zh-CN" },
  }),
}));

const uninstallPlugin = vi.fn(() => Promise.resolve());
const listPlugins = vi.fn(() => Promise.resolve([plugin()]));

vi.mock("./api", () => ({
  listPlugins: (...args: unknown[]) => listPlugins(...(args as [])),
  uninstallPlugin: (...args: unknown[]) => uninstallPlugin(...(args as [])),
  installPlugin: vi.fn(),
  setPluginEnabled: vi.fn(),
}));

vi.mock("../plugin-workers", () => ({ PluginWorkerManager: () => null }));
vi.mock("../plugin-workspace", () => ({
  usePluginWorkspaceStore: { getState: () => ({ refresh: vi.fn(() => Promise.resolve()) }) },
}));
vi.mock("../../platform/dialog", () => ({ pickFilePath: vi.fn() }));
vi.mock("../../platform/pluginWorkspace", () => ({ previewPluginPackage: vi.fn() }));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock("./PluginStorageSummary", () => ({ PluginStorageSummary: () => null }));
vi.mock("./PluginIcon", () => ({ PluginIcon: () => null }));

function plugin(): KnowledgePlugin {
  return {
    pluginId: "com.example.demo",
    name: "Demo",
    pluginType: "workspace",
    hasIcon: false,
    languageLabels: [],
    version: "1.0.0",
    status: "disabled",
    source: "local",
    capabilities: [],
    grantedPermissions: [],
    optionalWorkspacePermissions: [],
    optionalHostPermissions: [],
    hostPermissions: [],
    hasBackgroundTasks: false,
    workspaceIds: ["main"],
    hasWorkspaces: true,
    hasKnowledgeProviders: false,
    hasSkills: false,
    workers: [],
  };
}

async function openUninstallDialog() {
  render(<PluginManagerSection />);
  fireEvent.click(await screen.findByRole("button", { name: "cli.card.more" }));
  const uninstallItem = await screen.findByRole("menuitem", { name: "plugins.uninstall" });
  fireEvent.click(uninstallItem);
  return uninstallItem;
}

describe("PluginManagerSection 卸载防误触", () => {
  beforeEach(() => {
    uninstallPlugin.mockClear();
    listPlugins.mockClear();
  });

  it("点击卸载只打开确认对话框，不执行卸载", async () => {
    await openUninstallDialog();
    expect(screen.getByText("plugins.uninstallDialog.title")).toBeInTheDocument();
    expect(uninstallPlugin).not.toHaveBeenCalled();
  });

  it("取消关闭对话框且不卸载", async () => {
    await openUninstallDialog();
    fireEvent.click(screen.getByRole("button", { name: "plugins.uninstallDialog.cancel" }));
    expect(screen.queryByText("plugins.uninstallDialog.title")).not.toBeInTheDocument();
    expect(uninstallPlugin).not.toHaveBeenCalled();
  });

  it("确认后才卸载；默认保留派生数据（purge=false）", async () => {
    await openUninstallDialog();
    fireEvent.click(screen.getByRole("button", { name: "plugins.uninstallDialog.confirm" }));
    await waitFor(() => expect(uninstallPlugin).toHaveBeenCalledWith("com.example.demo", false));
  });

  it("取消勾选保留数据后，确认卸载传 purge=true", async () => {
    await openUninstallDialog();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "plugins.uninstallDialog.confirm" }));
    await waitFor(() => expect(uninstallPlugin).toHaveBeenCalledWith("com.example.demo", true));
  });
});
