import { describe, expect, it } from "vitest";
import {
  PLUGIN_AGENT_SENSITIVE_PERMISSIONS,
  PLUGIN_NETWORK_SENSITIVE_PERMISSIONS,
  PLUGIN_PERMISSION_UI_WINDOW_AUTOSTART,
  PLUGIN_SENSITIVE_PERMISSIONS,
  PLUGIN_WINDOW_APPEARANCE_PERMISSIONS,
  PLUGIN_WINDOW_SENSITIVE_PERMISSIONS,
  PLUGIN_WORKSPACE_SCOPED_PERMISSIONS,
  isWindowAppearancePermission,
  isWorkspaceScopedPermission,
} from "./constants";

describe("PLUGIN_WORKSPACE_SCOPED_PERMISSIONS", () => {
  it("matches the host workspace-scoped permission list", () => {
    expect([...PLUGIN_WORKSPACE_SCOPED_PERMISSIONS].sort()).toEqual([
      "account.balance",
      "account.usage",
      "account.usage.models",
      "agent.capture",
      "agent.context",
      "agent.events",
      "agent.lite",
      "agent.trigger",
      "editor.write_document",
      "files.dialog",
      "runtime.ai",
      "storage.blob",
      "storage.kv",
      "ui.open_external",
      "ui.window",
      "ui.window.always_on_top",
      "ui.window.autostart",
      "ui.window.hide_taskbar",
      "ui.window.position",
      "ui.window.transparent",
      "ui.window.web",
      "ui.window.web_any",
      "ui.workspace",
    ]);
  });

  it("keeps window sensitive permissions inside the workspace scope", () => {
    for (const permission of PLUGIN_WINDOW_SENSITIVE_PERMISSIONS) {
      expect(isWorkspaceScopedPermission(permission)).toBe(true);
    }
    expect(PLUGIN_WINDOW_SENSITIVE_PERMISSIONS).not.toContain("ui.window");
    expect(PLUGIN_WINDOW_SENSITIVE_PERMISSIONS).toContain("ui.window.autostart");
    expect(PLUGIN_WINDOW_SENSITIVE_PERMISSIONS).toContain("ui.window.web");
    expect(PLUGIN_WINDOW_SENSITIVE_PERMISSIONS).toContain("ui.window.web_any");
  });

  it("matches the host window appearance list and leaves web windows and autostart out", () => {
    expect([...PLUGIN_WINDOW_APPEARANCE_PERMISSIONS].sort()).toEqual([
      "ui.window",
      "ui.window.always_on_top",
      "ui.window.hide_taskbar",
      "ui.window.position",
      "ui.window.transparent",
    ]);
    for (const permission of PLUGIN_WINDOW_APPEARANCE_PERMISSIONS) {
      expect(isWorkspaceScopedPermission(permission)).toBe(true);
    }
    for (const permission of ["ui.window.web", "ui.window.web_any"]) {
      expect(isWindowAppearancePermission(permission)).toBe(false);
    }
    expect(isWindowAppearancePermission(PLUGIN_PERMISSION_UI_WINDOW_AUTOSTART)).toBe(false);
  });

  it("treats the recovered capabilities as workspace-scoped, not host", () => {
    for (const permission of ["ui.open_external", "agent.trigger", "agent.capture"]) {
      expect(isWorkspaceScopedPermission(permission)).toBe(true);
    }
    expect(isWorkspaceScopedPermission("editor.write_document")).toBe(true);
    expect(isWorkspaceScopedPermission("net.fetch")).toBe(false);
    expect(isWorkspaceScopedPermission("service.invoke")).toBe(false);
  });

  it("grants Agent Lite and account permissions per workspace, never to workers", () => {
    for (const permission of [
      "agent.lite",
      "account.balance",
      "account.usage.models",
      "account.usage",
    ]) {
      expect(isWorkspaceScopedPermission(permission)).toBe(true);
    }
  });

  it("keeps net.local a host-level sensitive permission", () => {
    expect(PLUGIN_NETWORK_SENSITIVE_PERMISSIONS).toEqual(["net.local"]);
    expect(PLUGIN_SENSITIVE_PERMISSIONS).toContain("net.local");
    expect(isWorkspaceScopedPermission("net.local")).toBe(false);
  });

  it("warns about agent.lite on install but not about the read-only account permissions", () => {
    expect(PLUGIN_AGENT_SENSITIVE_PERMISSIONS).toEqual(["agent.lite"]);
    expect(PLUGIN_SENSITIVE_PERMISSIONS).toContain("agent.lite");
    for (const permission of ["account.balance", "account.usage.models", "account.usage"]) {
      expect(PLUGIN_SENSITIVE_PERMISSIONS).not.toContain(permission);
    }
  });
});
