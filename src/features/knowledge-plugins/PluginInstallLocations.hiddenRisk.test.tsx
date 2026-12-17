/**
 * `ui.window.autostart` 已由安装页「启动方式」取代（用户 11-14），审阅框不列出它
 * （`isHiddenInstallPermission`），「出现位置」也不再给它风险提示；其他敏感项照常提示。
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PLUGIN_PERMISSION_UI_WINDOW_AUTOSTART } from "../../entities/knowledge-plugin/constants";
import { PluginInstallLocations } from "./PluginInstallLocations";
import { summarizeInstallLocations } from "./installLocationSummary";

const AUTOSTART_RISK_KEY = "plugins.install.locations.risk.autostart";

function autostartManifest(): Record<string, unknown> {
  return {
    contributions: {
      workspaces: [{ id: "main", title: "Notes" }],
      windows: [{ id: "clock", title: "Clock", workspace: "main" }],
    },
    requested_permissions: [
      { permission: "ui.window", worker: "host", optional: false },
      { permission: PLUGIN_PERMISSION_UI_WINDOW_AUTOSTART, worker: "host", optional: true },
      { permission: "ui.window.always_on_top", worker: "host", optional: true },
      { permission: "net.local", worker: "host", optional: true },
    ],
  };
}

describe("PluginInstallLocations hidden install permissions", () => {
  it("drops ui.window.autostart from the sensitive permissions and keeps the others", () => {
    expect(summarizeInstallLocations(autostartManifest()).sensitivePermissions).toEqual([
      "ui.window.always_on_top",
      "net.local",
    ]);
  });

  it("shows no autostart risk while the other sensitive risks still show", () => {
    render(<PluginInstallLocations manifest={autostartManifest()} />);
    // 风险说明是区块里的普通文字（不再有黄框 alert），按区块文本断言。
    const region = screen.getByRole("region", { name: "plugins.install.locations.title" });
    expect(region).toBeVisible();
    expect(region).not.toHaveTextContent(AUTOSTART_RISK_KEY);
    expect(region).toHaveTextContent("plugins.install.locations.risk.alwaysOnTop");
    expect(region).toHaveTextContent("plugins.install.locations.risk.netLocal");
  });

  it("renders nothing when the only request is autostart and there is no location", () => {
    const { container } = render(
      <PluginInstallLocations
        manifest={{
          requested_permissions: [
            { permission: PLUGIN_PERMISSION_UI_WINDOW_AUTOSTART, worker: "host" },
          ],
        }}
      />,
    );
    expect(screen.queryByText(AUTOSTART_RISK_KEY)).not.toBeInTheDocument();
    expect(container).toBeEmptyDOMElement();
  });
});
