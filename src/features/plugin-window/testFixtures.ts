import type { PluginWindowBootstrap, PluginWindowCapabilities } from "../../platform/pluginWindows";
import { FIXTURE_WORKSPACE_ID, pluginRecordFixture } from "../plugin-pages/testFixtures";
import { PLUGIN_WINDOW_CHROME } from "./constants";

export const FIXTURE_PLUGIN_ID = "com.example.window";
export const FIXTURE_WINDOW_ID = "float";
export const FIXTURE_HANDLE = "pw-handle-1";
export const FIXTURE_INSTANCE_ID = "instance-window";

export function capabilitiesFixture(
  overrides: Partial<PluginWindowCapabilities> = {},
): PluginWindowCapabilities {
  return {
    platform: "windows",
    chrome: PLUGIN_WINDOW_CHROME.APP,
    transparent: false,
    always_on_top: false,
    taskbar: true,
    rounded_corners: true,
    position: false,
    layouts: [{ id: "compact", size: { width: 200, height: 120 }, anchor: "center" }],
    ...overrides,
  };
}

export interface BootstrapFixtureOptions {
  capabilities?: Partial<PluginWindowCapabilities>;
  positionNotice?: boolean;
  declaredTransparent?: boolean;
  workspaceGranted?: boolean;
}

/** 测试用 bootstrap：插件记录复用 plugin-pages 的夹具，窗口声明按需补透明。 */
export function bootstrapFixture(options: BootstrapFixtureOptions = {}): PluginWindowBootstrap {
  const plugin = pluginRecordFixture({
    pluginId: FIXTURE_PLUGIN_ID,
    workspaceGranted: options.workspaceGranted,
    windows: [{ id: FIXTURE_WINDOW_ID }],
  });
  const windows = plugin.manifest.contributions?.windows ?? [];
  for (const window of windows) {
    Object.assign(window, { transparent: options.declaredTransparent ?? false });
  }
  return {
    window_handle: FIXTURE_HANDLE,
    plugin_id: FIXTURE_PLUGIN_ID,
    window_id: FIXTURE_WINDOW_ID,
    workspace_id: FIXTURE_WORKSPACE_ID,
    title: "Demo · Float",
    session: {
      instance_id: FIXTURE_INSTANCE_ID,
      nonce: "nonce-window",
      url: `http://127.0.0.1:17641/secure/plugin-ui/token-${FIXTURE_INSTANCE_ID}/index.html`,
      expires_at: 0,
    },
    capabilities: capabilitiesFixture(options.capabilities),
    position_notice: options.positionNotice ?? false,
    plugin,
  };
}
