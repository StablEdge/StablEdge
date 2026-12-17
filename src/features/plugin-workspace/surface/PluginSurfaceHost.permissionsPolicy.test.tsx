import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  PLUGIN_SURFACE_ALLOW,
  PLUGIN_SURFACE_KIND,
  PLUGIN_SURFACE_SANDBOX,
  type PluginSurfaceHostKind,
} from "./pluginSurfaceConstants";
import { PluginSurfaceHost } from "./PluginSurfaceHost";
import type { PluginSurfaceRequestHandler } from "./pluginSurfaceTypes";

vi.mock("../../../stores/themeStore", () => ({
  selectIsDark: () => false,
  useThemeStore: (selector: (state: unknown) => unknown) => selector({}),
}));

const VERSION = "1.0";
const NONCE = "nonce-permissions";
const ALLOW_ATTRIBUTE = "allow";
const CLIPBOARD_WRITE = "clipboard-write";
const CLIPBOARD_READ = "clipboard-read";
const SANDBOX_ATTRIBUTE = "sandbox";
const SANDBOX_TOKEN_SEPARATOR = /\s+/;

/**
 * Q457 8-4：iframe 不带 allow-same-origin 是插件调不到宿主命令的唯一不变量。预期值按字面值
 * 手写、不引用 PLUGIN_SURFACE_SANDBOX，改常量时这里必须同步人工复核。
 */
const EXPECTED_SANDBOX_TOKENS: Readonly<Record<PluginSurfaceHostKind, readonly string[]>> = {
  workspace: ["allow-scripts", "allow-downloads"],
  window: ["allow-scripts", "allow-downloads"],
  page: ["allow-scripts", "allow-downloads"],
  editor: ["allow-scripts", "allow-downloads"],
  profile: ["allow-scripts"],
  topbar: ["allow-scripts"],
  starter_view: ["allow-scripts"],
};
const FORBIDDEN_SANDBOX_TOKENS = ["allow-same-origin", "allow-top-navigation"] as const;

const INTERACTIVE_KINDS: readonly PluginSurfaceHostKind[] = [
  PLUGIN_SURFACE_KIND.WORKSPACE,
  PLUGIN_SURFACE_KIND.WINDOW,
  PLUGIN_SURFACE_KIND.PAGE,
  PLUGIN_SURFACE_KIND.EDITOR,
  PLUGIN_SURFACE_KIND.STARTER_VIEW,
];
const PASSIVE_KINDS: readonly PluginSurfaceHostKind[] = [
  PLUGIN_SURFACE_KIND.PROFILE,
  PLUGIN_SURFACE_KIND.TOPBAR,
];

const echoHandler: PluginSurfaceRequestHandler = async ({ envelope }) => ({
  method: envelope.method,
});

function mountFrame(surfaceKind: PluginSurfaceHostKind): HTMLIFrameElement {
  const instanceId = `instance-permissions-${surfaceKind}`;
  const view = render(
    <PluginSurfaceHost
      pluginId="com.example.permissions"
      workspaceId="main"
      instanceId={instanceId}
      surfaceKind={surfaceKind}
      nonce={NONCE}
      url={`http://127.0.0.1:17641/secure/plugin-ui/token-${instanceId}/index.html`}
      bridgeVersion={VERSION}
      title={instanceId}
      handler={echoHandler}
    />,
  );
  const frame = view.container.querySelector<HTMLIFrameElement>("iframe");
  if (!frame) throw new Error(`iframe is not mounted for ${surfaceKind}`);
  return frame;
}

describe("PluginSurfaceHost iframe permissions policy", () => {
  it("covers every surface kind as either interactive or passive", () => {
    const classified = [...INTERACTIVE_KINDS, ...PASSIVE_KINDS].sort();
    expect(classified).toEqual(Object.values(PLUGIN_SURFACE_KIND).sort());
  });

  it.each(INTERACTIVE_KINDS)("delegates only clipboard-write to the %s surface", (kind) => {
    const frame = mountFrame(kind);
    expect(frame.getAttribute(ALLOW_ATTRIBUTE)).toBe(CLIPBOARD_WRITE);
    expect(frame.getAttribute("sandbox")).toBe(PLUGIN_SURFACE_SANDBOX[kind]);
  });

  it.each(PASSIVE_KINDS)("delegates nothing to the %s surface", (kind) => {
    const frame = mountFrame(kind);
    expect(frame.hasAttribute(ALLOW_ATTRIBUTE)).toBe(false);
    expect(frame.getAttribute("sandbox")).toBe(PLUGIN_SURFACE_SANDBOX[kind]);
  });

  it("never delegates clipboard-read or any feature besides clipboard-write", () => {
    for (const value of Object.values(PLUGIN_SURFACE_ALLOW)) {
      if (value === undefined) continue;
      expect(value).not.toContain(CLIPBOARD_READ);
      const features = value
        .split(";")
        .map((feature) => feature.trim())
        .filter(Boolean);
      expect(features).toEqual([CLIPBOARD_WRITE]);
    }
  });

  it.each(Object.values(PLUGIN_SURFACE_KIND))("renders literal sandbox tokens on %s", (kind) => {
    const sandbox = mountFrame(kind).getAttribute(SANDBOX_ATTRIBUTE);
    expect(sandbox).not.toBeNull();
    const tokens = (sandbox ?? "").split(SANDBOX_TOKEN_SEPARATOR).filter(Boolean);
    expect(tokens).toEqual(EXPECTED_SANDBOX_TOKENS[kind]);
    for (const forbidden of FORBIDDEN_SANDBOX_TOKENS) {
      expect(tokens).not.toContain(forbidden);
      expect(sandbox).not.toContain(forbidden);
    }
  });

  it("keeps the sandbox presets free of same-origin and navigation escapes", () => {
    for (const value of Object.values(PLUGIN_SURFACE_SANDBOX)) {
      expect(value).not.toContain("allow-same-origin");
      expect(value).not.toContain("allow-top-navigation");
      expect(value).not.toContain("allow-popups");
    }
  });
});
