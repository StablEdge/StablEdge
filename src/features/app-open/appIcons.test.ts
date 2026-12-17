import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", () => ({ invokeCmd }));
vi.mock("../../platform/log", () => ({ logger: { warn: vi.fn() } }));

import { CMD } from "../../platform/commands";
import { __resetPathIconsForTests, loadPathIcon, usePathIconStore } from "./appIcons";

const ICON = "data:image/png;base64,AA";

beforeEach(() => {
  __resetPathIconsForTests();
  invokeCmd.mockReset();
});

describe("路径图标缓存", () => {
  it("同一路径只取一次，结果直接复用", async () => {
    invokeCmd.mockResolvedValue(ICON);
    loadPathIcon("D:/a/report.docx");
    await vi.waitFor(() =>
      expect(usePathIconStore.getState().icons["D:/a/report.docx"]).toBe(ICON),
    );

    loadPathIcon("D:/a/report.docx");
    expect(invokeCmd).toHaveBeenCalledTimes(1);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_PATH_ICON, { path: "D:/a/report.docx" });
  });

  it("取不到图标也缓存 null，不反复重试", async () => {
    invokeCmd.mockResolvedValue(null);
    loadPathIcon("D:/a/missing.bin");
    await vi.waitFor(() =>
      expect("D:/a/missing.bin" in usePathIconStore.getState().icons).toBe(true),
    );

    loadPathIcon("D:/a/missing.bin");
    expect(invokeCmd).toHaveBeenCalledTimes(1);
  });

  it("请求失败按取不到处理", async () => {
    invokeCmd.mockRejectedValue(new Error("boom"));
    loadPathIcon("D:/a/x.png");
    await vi.waitFor(() => expect(usePathIconStore.getState().icons["D:/a/x.png"]).toBeNull());
  });
});
