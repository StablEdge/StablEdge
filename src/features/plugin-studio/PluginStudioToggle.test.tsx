import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const invokeCmd = vi.hoisted(() => vi.fn(async () => true));
vi.mock("../../platform/invoke", () => ({ invokeCmd }));
vi.mock("../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope-1" }));

import { CMD } from "../../platform/commands";
import { useConfigStore, type UserConfigPatch } from "../../stores/configStore";
import { PluginStudioToggle } from "./PluginStudioToggle";

type Config = NonNullable<ReturnType<typeof useConfigStore.getState>["config"]>;

function seed(enabled: boolean) {
  const saveConfig = vi.fn(async (patch: UserConfigPatch) => {
    const current = useConfigStore.getState().config as Config;
    const fields = typeof patch === "function" ? patch(current) : patch;
    useConfigStore.setState({ config: { ...current, ...fields } });
  });
  useConfigStore.setState({
    config: { pluginStudioEnabled: enabled } as Config,
    saveConfig,
  });
  return saveConfig;
}

describe("PluginStudioToggle", () => {
  beforeEach(() => invokeCmd.mockClear());

  it("开启只写配置，不动授权", async () => {
    const saveConfig = seed(false);
    render(<PluginStudioToggle />);
    const toggle = screen.getByTestId("plugin-studio-toggle");
    expect(toggle).toHaveAttribute("aria-checked", "false");

    fireEvent.click(toggle);

    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
    expect(saveConfig).toHaveBeenCalledWith(expect.objectContaining({ pluginStudioEnabled: true }));
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("关闭时同时收回会话授权", async () => {
    seed(true);
    render(<PluginStudioToggle />);
    const toggle = screen.getByTestId("plugin-studio-toggle");

    fireEvent.click(toggle);

    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
    expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_STUDIO_GRANT_REVOKE, {
      scopeToken: "scope-1",
    });
  });
});
