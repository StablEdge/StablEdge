// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  save: vi.fn(),
  isMacOS: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: mocks.open,
  save: mocks.save,
}));
vi.mock("./os", () => ({ isMacOS: mocks.isMacOS }));

import { pickFilePath, pickFilePaths, pickSaveFilePath } from "./dialog";

const FILTERS = [{ name: "StablEdge Ability", extensions: ["zip", "seplugin"] }];

describe("系统对话框的扩展名过滤器", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.open.mockResolvedValue(null);
    mocks.save.mockResolvedValue(null);
  });

  describe("macOS", () => {
    beforeEach(() => mocks.isMacOS.mockReturnValue(true));

    // rfd 0.16 在 macOS 26 上会把带过滤器的面板里所有条目置灰，见 `usableFilters`。
    it("选文件时不下发过滤器", async () => {
      await pickFilePath({ title: "选择技能或插件文件", filters: FILTERS });

      expect(mocks.open).toHaveBeenCalledWith(
        expect.objectContaining({ filters: undefined, directory: false, multiple: false }),
      );
    });

    it("多选与另存同样不下发过滤器", async () => {
      await pickFilePaths({ filters: FILTERS });
      await pickSaveFilePath({ defaultPath: "plugin.seplugin", filters: FILTERS });

      expect(mocks.open).toHaveBeenCalledWith(expect.objectContaining({ filters: undefined }));
      expect(mocks.save).toHaveBeenCalledWith(
        // 另存靠 `defaultPath` 自带扩展名兜底，过滤器不再负责补全。
        expect.objectContaining({ filters: undefined, defaultPath: "plugin.seplugin" }),
      );
    });
  });

  describe("非 macOS", () => {
    beforeEach(() => mocks.isMacOS.mockReturnValue(false));

    it("原样下发过滤器", async () => {
      await pickFilePath({ filters: FILTERS });
      await pickSaveFilePath({ filters: FILTERS });

      expect(mocks.open).toHaveBeenCalledWith(expect.objectContaining({ filters: FILTERS }));
      expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ filters: FILTERS }));
    });
  });
});
