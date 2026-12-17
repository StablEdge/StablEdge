import { beforeEach, describe, expect, it, vi } from "vitest";

let label: string | null = "main";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => {
    if (label === null) throw new TypeError("no tauri metadata");
    return { label };
  },
}));

vi.mock("./invoke", () => ({ invokeCmd: vi.fn() }));

import { currentWindowLabel, isMainWindow } from "./windowIdentity";

describe("windowIdentity", () => {
  beforeEach(() => {
    label = "main";
  });

  it("reads the Tauri window label", () => {
    label = "workspace-17-2";
    expect(currentWindowLabel()).toBe("workspace-17-2");
    expect(isMainWindow()).toBe(false);
  });

  it("treats a missing Tauri runtime as the main window", () => {
    label = null;
    expect(currentWindowLabel()).toBe("main");
    expect(isMainWindow()).toBe(true);
  });
});
