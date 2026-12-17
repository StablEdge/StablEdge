/**
 * 外置窗口插件的启动方式：与无界面插件同一组「常驻 / 手动」控件，换成窗口文案（用户 11-14 定）。
 *
 * 从 `PluginCard.test.tsx` 拆出，直接渲染这一栏；详情页是否显示它由 `showsActivationModeField`
 * 判定，这里一并断言。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import {
  showsActivationModeField,
  usePluginActivationStore,
} from "../plugin-workspace/pluginActivationStore";
import { PluginActivationModeField } from "./PluginActivationModeField";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "zh-CN" },
  }),
}));

const setPluginResident = vi.hoisted(() =>
  vi.fn((pluginId: string, resident: boolean) => Promise.resolve(resident ? [pluginId] : [])),
);
vi.mock("../../platform/pluginWorkers", () => ({
  listResidentPlugins: () => Promise.resolve([]),
  setPluginResident,
}));

vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

function plugin(overrides: Partial<KnowledgePlugin> = {}): KnowledgePlugin {
  return {
    pluginId: "com.example.demo",
    name: "Demo",
    pluginType: "workspace",
    hasIcon: false,
    languageLabels: [],
    version: "1.0.0",
    status: "enabled",
    source: "local",
    capabilities: [],
    grantedPermissions: [],
    optionalWorkspacePermissions: ["ui.open_external", "agent.trigger", "agent.capture"],
    optionalHostPermissions: ["net.fetch"],
    hostPermissions: [],
    hasBackgroundTasks: false,
    workspaceIds: ["main"],
    hasWorkspaces: true,
    hasKnowledgeProviders: false,
    hasSkills: false,
    workers: [],
    ...overrides,
  };
}

describe("PluginActivationModeField window launch copy", () => {
  it("offers window launch plugins resident or manual with window copy", async () => {
    usePluginActivationStore.setState(usePluginActivationStore.getInitialState(), true);
    const windowPlugin = plugin({ hasWorkspaces: true, launchWindowWorkspaceIds: ["main"] });
    expect(showsActivationModeField(windowPlugin)).toBe(true);
    render(<PluginActivationModeField plugin={windowPlugin} />);

    // 两套文案的标题统一叫「使用方式」（用户 12-02），选项和说明仍按窗口插件的说法。
    expect(screen.getByText("plugins.detail.section.usage")).toBeInTheDocument();
    expect(screen.getByText("plugins.activation.window.onDemandHint")).toBeInTheDocument();
    const resident = screen.getByRole("radio", { name: "plugins.activation.window.resident" });
    expect(screen.getByRole("radio", { name: "plugins.activation.window.onDemand" })).toBeChecked();
    fireEvent.click(resident);
    await waitFor(() => expect(resident).toBeChecked());
    expect(setPluginResident).toHaveBeenCalledWith("com.example.demo", true);
    expect(screen.getByText("plugins.activation.window.residentHint")).toBeInTheDocument();
  });
});
