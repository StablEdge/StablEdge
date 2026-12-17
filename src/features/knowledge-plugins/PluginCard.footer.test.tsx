/**
 * 插件卡底部：只有启停开关和 ⋯（卸载标红）。开关、⋯ 都不冒泡到卡片（不打开详情）；
 * 开关受 `plugin.status` 控制，上层取消启用（顶栏冲突 / 本地模式确认）时自然回到关；
 * 内置插件不能卸载，⋯ 里没有菜单项，整个 ⋯ 不渲染。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { PLUGIN_SOURCE_BUILTIN } from "../../entities/knowledge-plugin/constants";
import { initI18n } from "../../i18n";
import { PluginCard } from "./PluginCard";

vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));
vi.mock("./PluginIcon", () => ({ PluginIcon: () => null }));

const SWITCH_NAME = "启用或停用 Demo";
const MORE_NAME = "Demo 的更多操作";
const UNINSTALL_NAME = "卸载";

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
    optionalWorkspacePermissions: [],
    optionalHostPermissions: [],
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

function renderCard(value: KnowledgePlugin = plugin(), busy: string | null = null) {
  const handlers = { onOpen: vi.fn(), onToggle: vi.fn(), onRemove: vi.fn() };
  render(<PluginCard plugin={value} domainLabel="插件" busy={busy} {...handlers} />);
  return handlers;
}

describe("PluginCard 底部开关与 ⋯", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("点开关只调 onToggle，不打开详情；键盘操作也不冒泡", () => {
    const value = plugin();
    const { onOpen, onToggle } = renderCard(value);
    const toggle = screen.getByRole("switch", { name: SWITCH_NAME });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    fireEvent.keyDown(toggle, { key: "Enter" });
    expect(onToggle).toHaveBeenCalledWith(value, false);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("停用插件点开关请求启用；上层取消（status 没变）时开关仍是关", () => {
    const value = plugin({ status: "disabled" });
    const { onToggle } = renderCard(value);
    const toggle = screen.getByRole("switch", { name: SWITCH_NAME });
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledWith(value, true);
    expect(toggle).toHaveAttribute("aria-checked", "false");
  });

  it("点 ⋯ 不打开详情；菜单只有标红的「卸载」，点了调 onRemove", async () => {
    const value = plugin();
    const { onOpen, onRemove } = renderCard(value);
    fireEvent.click(screen.getByRole("button", { name: MORE_NAME }));
    expect(onOpen).not.toHaveBeenCalled();
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([UNINSTALL_NAME]);
    expect(items[0]).toHaveClass("text-danger");
    fireEvent.click(items[0]);
    expect(onRemove).toHaveBeenCalledWith(value);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("内置插件没有 ⋯，开关照常显示", () => {
    renderCard(plugin({ source: PLUGIN_SOURCE_BUILTIN }));
    expect(screen.getByRole("switch", { name: SWITCH_NAME })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: MORE_NAME })).toBeNull();
  });

  it("有操作进行中时开关禁用", () => {
    renderCard(plugin(), "toggle:com.example.demo");
    expect(screen.getByRole("switch", { name: SWITCH_NAME })).toBeDisabled();
  });

  it("点卡片本身仍打开详情", () => {
    const { onOpen } = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Demo" }));
    expect(onOpen).toHaveBeenCalledOnce();
  });
});
