import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SHELL_VIEW, resolveShellView, type ShellViewInput } from "./shellView";

const READY: ShellViewInput = {
  startupFailure: null,
  serverReady: true,
  serverError: false,
  isAuthenticated: true,
  sidecarStatus: "ready",
  hasConfig: true,
  configError: null,
  setupCompleted: true,
  globalFolderGate: "ready",
  prefsSettled: true,
};

function view(patch: Partial<ShellViewInput>) {
  return resolveShellView({ ...READY, ...patch });
}

describe("resolveShellView", () => {
  it("原来转圈的六个等待分支都判成 WAITING（交给加载画面）", () => {
    expect(view({ startupFailure: undefined })).toBe(SHELL_VIEW.WAITING);
    expect(view({ serverReady: false })).toBe(SHELL_VIEW.WAITING);
    expect(view({ sidecarStatus: "unknown" })).toBe(SHELL_VIEW.WAITING);
    expect(view({ hasConfig: false })).toBe(SHELL_VIEW.WAITING);
    expect(view({ globalFolderGate: "loading" })).toBe(SHELL_VIEW.WAITING);
    expect(view({ prefsSettled: false })).toBe(SHELL_VIEW.WAITING);
  });

  it("出错和需要用户操作的分支不是等待", () => {
    expect(view({ startupFailure: { kind: "x" } })).toBe(SHELL_VIEW.STARTUP_FAILURE);
    expect(view({ serverError: true })).toBe(SHELL_VIEW.SERVER_ERROR);
    expect(view({ isAuthenticated: false })).toBe(SHELL_VIEW.AUTH);
    expect(view({ sidecarStatus: "failed" })).toBe(SHELL_VIEW.SIDECAR_FAILED);
    expect(view({ hasConfig: false, configError: "boom" })).toBe(SHELL_VIEW.CONFIG_ERROR);
    expect(view({ globalFolderGate: "error" })).toBe(SHELL_VIEW.GLOBAL_FOLDER_ERROR);
    expect(view({ globalFolderGate: "setup" })).toBe(SHELL_VIEW.GLOBAL_FOLDER_SETUP);
    expect(view({ setupCompleted: false })).toBe(SHELL_VIEW.ONBOARDING);
    expect(view({})).toBe(SHELL_VIEW.READY);
  });

  it("优先级与拆分前一致：未登录先于 sidecar，配置先于全局目录和引导", () => {
    expect(view({ isAuthenticated: false, sidecarStatus: "unknown" })).toBe(SHELL_VIEW.AUTH);
    expect(view({ serverReady: false, serverError: true })).toBe(SHELL_VIEW.WAITING);
    expect(view({ hasConfig: false, setupCompleted: false })).toBe(SHELL_VIEW.WAITING);
    expect(view({ globalFolderGate: "setup", setupCompleted: false })).toBe(
      SHELL_VIEW.GLOBAL_FOLDER_SETUP,
    );
    expect(view({ setupCompleted: false, prefsSettled: false })).toBe(SHELL_VIEW.ONBOARDING);
  });

  it("主壳和语言包外壳里不再有转圈", () => {
    for (const rel of ["./AppShell.tsx", "../../i18n/I18nAppShell.tsx"]) {
      const text = readFileSync(new URL(rel, import.meta.url), "utf-8");
      expect(text).not.toContain("animate-spin");
    }
  });
});
