import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePlugin } from "../../../../entities/knowledge-plugin/model";
import { initI18n } from "../../../../i18n";
import { useUiPreferences } from "../../../../stores/uiPreferencesStore";
import {
  PREF_KEY_EXAMPLES_HIDDEN,
  PREF_KEY_EXAMPLES_MORE,
  PREF_KEY_EXAMPLES_PLUGINS,
  PREF_KEY_EXAMPLES_SHOW,
  PREF_KEY_EXAMPLES_TODO,
  pluginExamplePrefKey,
} from "../../../chat/example-prompts/examplePrefs";
import { SETTINGS_SEARCH_SECTIONS } from "../../../conversation-search/settingsSearchIndex";
import { ExampleCardSettings } from "./ExampleCardSettings";

const listPlugins = vi.hoisted(() => vi.fn<() => Promise<KnowledgePlugin[]>>());
vi.mock("../../../knowledge-plugins/api", () => ({ listPlugins }));
// 本文件测开放插件的系统：宿主平台固定成非 Linux，在哪种系统上跑结果都一样（Linux 见 `.host.test`）。
vi.mock("../../../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/hostPlatform")>()),
  isLinuxHost: () => false,
}));

const SHOW = "显示示例卡";
const MORE = "显示更多示例";
const TODO = "显示待办卡";
const PLUGINS = "显示插件提供的卡片";
const RESTORE = "全部恢复";

function plugin(overrides: Partial<KnowledgePlugin>): KnowledgePlugin {
  return {
    pluginId: "com.example.notes",
    name: "Notes",
    pluginType: "utility",
    hasIcon: false,
    languageLabels: [],
    version: "1.0.0",
    status: "enabled",
    source: "package",
    capabilities: [],
    grantedPermissions: [],
    optionalWorkspacePermissions: [],
    optionalHostPermissions: [],
    hostPermissions: [],
    hasBackgroundTasks: false,
    workspaceIds: [],
    hasWorkspaces: false,
    hasKnowledgeProviders: false,
    hasSkills: false,
    starterCards: { count: 2, dynamic: false },
    workers: [],
    ...overrides,
  };
}

const toggle = (name: string) => screen.getByRole("switch", { name });

describe("设置 › 通用 › 对话 ›「新对话示例卡」", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    useUiPreferences.setState({ values: {} });
    listPlugins.mockReset().mockResolvedValue([]);
  });

  it("开关缺省全开；没有藏卡时「全部恢复」不可点", () => {
    render(<ExampleCardSettings />);

    expect(screen.getByText("新对话示例卡")).toBeInTheDocument();
    expect(toggle(SHOW)).toHaveAttribute("aria-checked", "true");
    expect(toggle(MORE)).toHaveAttribute("aria-checked", "true");
    expect(toggle(TODO)).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("button", { name: RESTORE })).toBeDisabled();
  });

  it('开关写进 ui_pref 的 "0" / "1"', () => {
    render(<ExampleCardSettings />);

    fireEvent.click(toggle(MORE));
    expect(useUiPreferences.getState().values[PREF_KEY_EXAMPLES_MORE]).toBe("0");
    expect(useUiPreferences.getState().values[PREF_KEY_EXAMPLES_SHOW]).toBeUndefined();

    fireEvent.click(toggle(TODO));
    expect(useUiPreferences.getState().values[PREF_KEY_EXAMPLES_TODO]).toBe("0");

    fireEvent.click(toggle(SHOW));
    expect(useUiPreferences.getState().values[PREF_KEY_EXAMPLES_SHOW]).toBe("0");
  });

  it("总开关关掉时子项不可点", () => {
    useUiPreferences.setState({ values: { [PREF_KEY_EXAMPLES_SHOW]: "0" } });
    render(<ExampleCardSettings />);

    expect(screen.getByTestId("example-card-sub-rows")).toHaveAttribute("aria-disabled", "true");
    expect(toggle(MORE)).toBeDisabled();
    expect(toggle(TODO)).toBeDisabled();
    expect(toggle(SHOW)).not.toBeDisabled();
  });

  it("显示已藏张数，「全部恢复」清空列表", () => {
    useUiPreferences.setState({
      values: { [PREF_KEY_EXAMPLES_HIDDEN]: JSON.stringify(["preset:newPpt", "preset:ppt"]) },
    });
    render(<ExampleCardSettings />);

    expect(screen.getByText(/已隐藏 2 张/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: RESTORE }));

    expect(useUiPreferences.getState().values[PREF_KEY_EXAMPLES_HIDDEN]).toBe("[]");
    expect(screen.getByRole("button", { name: RESTORE })).toBeDisabled();
  });

  it("只列已启用、声明了示例卡的插件，逐个开关写 examples.plugin.<id>", async () => {
    listPlugins.mockResolvedValue([
      plugin({ pluginId: "com.example.notes", name: "Notes" }),
      plugin({
        pluginId: "com.example.feed",
        name: "Feed",
        starterCards: { count: 3, dynamic: true },
      }),
      plugin({ pluginId: "com.example.off", name: "Paused", status: "disabled" }),
      plugin({ pluginId: "com.example.plain", name: "Plain", starterCards: null }),
    ]);
    useUiPreferences.setState({ values: { [pluginExamplePrefKey("com.example.feed")]: "0" } });
    render(<ExampleCardSettings />);

    expect(await screen.findByRole("switch", { name: "Notes" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(toggle("Feed")).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByRole("switch", { name: "Paused" })).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Plain" })).not.toBeInTheDocument();
    expect(screen.getByText("会在新对话页显示示例卡（2 张）")).toBeInTheDocument();
    expect(screen.getByText(/最多 3 张/)).toBeInTheDocument();

    const pref = (pluginId: string) =>
      useUiPreferences.getState().values[pluginExamplePrefKey(pluginId)];
    fireEvent.click(toggle("Notes"));
    expect(pref("com.example.notes")).toBe("0");
    fireEvent.click(toggle("Feed"));
    expect(pref("com.example.feed")).toBe("1");
  });

  it("关掉「显示插件提供的卡片」后逐个插件的开关不可点", async () => {
    listPlugins.mockResolvedValue([plugin({})]);
    render(<ExampleCardSettings />);
    expect(await screen.findByRole("switch", { name: "Notes" })).not.toBeDisabled();

    fireEvent.click(toggle(PLUGINS));
    expect(useUiPreferences.getState().values[PREF_KEY_EXAMPLES_PLUGINS]).toBe("0");
    expect(screen.getByTestId("example-plugin-rows")).toHaveAttribute("aria-disabled", "true");
    expect(toggle("Notes")).toBeDisabled();
  });

  it("没有提供示例卡的插件时写一句说明", async () => {
    render(<ExampleCardSettings />);
    expect(await screen.findByTestId("example-plugin-empty")).toBeInTheDocument();
  });

  it("设置搜索能搜到这一组", () => {
    expect(SETTINGS_SEARCH_SECTIONS["general.chat"]).toContain("general.chat.examples.title");
    expect(SETTINGS_SEARCH_SECTIONS["general.chat"]).toContain("general.chat.examples.more.title");
    expect(SETTINGS_SEARCH_SECTIONS["general.chat"]).toContain("general.chat.examples.todo.title");
    expect(SETTINGS_SEARCH_SECTIONS["general.chat"]).toContain(
      "general.chat.examples.plugins.title",
    );
  });
});
