/**
 * 输入框「能力」弹层按宿主系统少画一块：不开放插件的系统（Linux）上只有技能面板，
 * 插件面板连同创作模式开关都不画。宿主平台在这里显式切换。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const host = vi.hoisted(() => ({ linux: false }));
vi.mock("../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/hostPlatform")>()),
  isLinuxHost: () => host.linux,
}));

const fetchSkillList = vi.hoisted(() => vi.fn());
vi.mock("./chatHelpers", () => ({ fetchSkillList }));
vi.mock("../../features/plugin-workspace/pluginActivationStore", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../features/plugin-workspace/pluginActivationStore")
  >()),
  usePluginActivationStore: (
    selector: (state: {
      toggleForThread: unknown;
      surfaceAnchors: unknown;
      modes: unknown;
    }) => unknown,
  ) => selector({ toggleForThread: vi.fn(), surfaceAnchors: {}, modes: {} }),
}));
vi.mock("../../features/plugin-window/useOpenPluginWindows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/plugin-window/useOpenPluginWindows")>()),
  useOpenPluginWindows: () => [],
}));
const workspaceState = vi.hoisted(() => ({
  available: [] as unknown[],
  sessions: {} as Record<string, unknown>,
  refresh: vi.fn(async () => {}),
  open: vi.fn(async () => {}),
  close: vi.fn(async () => {}),
}));
vi.mock("../../features/plugin-workspace/pluginWorkspaceStore", () => ({
  usePluginWorkspaceStore: Object.assign(
    (selector: (state: typeof workspaceState) => unknown) => selector(workspaceState),
    { getState: () => workspaceState },
  ),
}));
vi.mock("../../platform/pluginWindows", () => ({
  openPluginWindow: vi.fn(async () => ({ window_handle: "h" })),
  closePluginWindow: vi.fn(async () => {}),
}));
vi.mock("../../features/plugin-workspace/usePluginActivation", () => ({
  useActivationThreadKey: () => "thread-1",
  usePluginActivationItems: () => [],
}));
vi.mock("../../features/plugin-studio/PluginStudioToggle", () => ({
  PluginStudioToggle: () => <div data-testid="plugin-studio-toggle" />,
}));

import { ChatCapabilityPicker } from "./ChatSkillPluginPickers";

async function openPanel(): Promise<HTMLElement> {
  render(<ChatCapabilityPicker onPickSkill={vi.fn()} />);
  fireEvent.click(screen.getByTestId("chat-capability-picker"));
  return screen.findByTestId("capability-panel");
}

function panelIds(panel: HTMLElement): (string | null)[] {
  return [...panel.children].map((child) => child.getAttribute("data-testid"));
}

beforeEach(() => {
  host.linux = false;
  fetchSkillList.mockReset().mockResolvedValue([]);
});

describe("ChatCapabilityPicker · 按宿主系统", () => {
  it("非 Linux：技能、插件两块面板都画，插件面板底部有创作模式开关", async () => {
    const panel = await openPanel();

    expect(panelIds(panel)).toEqual(["capability-skills", "capability-plugins"]);
    expect(screen.getByTestId("plugin-studio-toggle")).toBeInTheDocument();
  });

  it("Linux 图形版和其它系统一样：技能、插件两块面板都画，有创作模式开关（用户 11-23 15:5x 更正）", async () => {
    host.linux = true;
    const panel = await openPanel();

    expect(panelIds(panel)).toEqual(["capability-skills", "capability-plugins"]);
    expect(screen.getByTestId("plugin-studio-toggle")).toBeInTheDocument();
  });
});
