/**
 * 「新对话示例卡」按宿主系统：图形版在所有系统上都开放插件（Linux 也一样，用户 11-23 15:5x 更正），
 * 「显示插件提供的卡片」和逐个插件的开关都画。宿主平台在这里显式切换。
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ linux: false }));
vi.mock("../../../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/hostPlatform")>()),
  isLinuxHost: () => host.linux,
}));
vi.mock("../../../knowledge-plugins/api", () => ({ listPlugins: vi.fn(async () => []) }));

import { initI18n } from "../../../../i18n";
import { useUiPreferences } from "../../../../stores/uiPreferencesStore";
import { ExampleCardSettings } from "./ExampleCardSettings";

const TODO = "显示待办卡";
const PLUGINS = "显示插件提供的卡片";

describe("设置 › 通用 › 对话 ›「新对话示例卡」· 按宿主系统", () => {
  beforeEach(async () => {
    host.linux = false;
    await initI18n("zh-CN");
    useUiPreferences.setState({ values: {} });
  });

  it("非 Linux：插件卡开关和逐个插件那一段都画", () => {
    render(<ExampleCardSettings />);

    expect(screen.getByRole("switch", { name: PLUGINS })).toBeInTheDocument();
    expect(screen.getByTestId("example-plugin-rows")).toBeInTheDocument();
  });

  it("Linux：这两行同样画，其它开关照常", () => {
    host.linux = true;
    render(<ExampleCardSettings />);

    expect(screen.getByRole("switch", { name: PLUGINS })).toBeInTheDocument();
    expect(screen.getByTestId("example-plugin-rows")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: TODO })).toBeInTheDocument();
  });
});
