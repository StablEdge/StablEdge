/**
 * 回归：插件列表首次读完之前显示骨架，不先闪一下「没有插件」的空状态。
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { PluginManagerSection } from "./PluginManagerSection";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "zh-CN" },
  }),
}));

let resolveList: (plugins: KnowledgePlugin[]) => void = () => {};
const listPlugins = vi.fn(
  () => new Promise<KnowledgePlugin[]>((resolve) => (resolveList = resolve)),
);

vi.mock("./api", () => ({
  listPlugins: (...args: unknown[]) => listPlugins(...(args as [])),
  uninstallPlugin: vi.fn(),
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

describe("PluginManagerSection 首次加载", () => {
  it("读完之前是骨架而不是空状态，读完后换成卡片", async () => {
    render(<PluginManagerSection />);

    expect(screen.getAllByTestId("card-skeleton").length).toBeGreaterThan(0);
    expect(screen.queryByText("pluginMarketplace.empty")).toBeNull();

    resolveList([plugin()]);
    expect(await screen.findByText("Demo")).toBeInTheDocument();
    expect(screen.queryByTestId("card-skeleton")).toBeNull();
  });
});
