/**
 * 包裹「打开」的去向（「/」稿第 3b 节）：插件包（`.seplugin`）的文件包裹双击走插件安装审阅，
 * 不进编辑器；编辑器能开的文件照旧开成编辑器标签。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  openWith: vi.fn(),
  openChatFile: vi.fn(),
}));
vi.mock("../../open-with/openWith", () => ({ openWith: mocks.openWith }));
vi.mock("../../chat-peek/openFromChat", () => ({ openChatFile: mocks.openChatFile }));
vi.mock("../../chat-workspace/revealInFilePanel", () => ({ revealInFilePanel: vi.fn() }));
vi.mock("../../../stores/workspacePath", () => ({ resolveWorkspacePath: (p: string) => p }));

import { openFileChip } from "./chatChipOpeners";

describe("openFileChip", () => {
  beforeEach(() => {
    mocks.openWith.mockReset().mockResolvedValue(undefined);
    mocks.openChatFile.mockReset().mockResolvedValue(undefined);
  });

  it("插件包交给 openWith（由它路由到安装审阅），不进编辑器", () => {
    openFileChip("D:/out/Writer.SEPLUGIN");
    expect(mocks.openChatFile).not.toHaveBeenCalled();
    expect(mocks.openWith).toHaveBeenCalledWith({
      path: "D:/out/Writer.SEPLUGIN",
      source: "chatPath",
    });
  });

  it("编辑器能开的文件直接开成编辑器标签", () => {
    openFileChip("D:/docs/readme.md");
    expect(mocks.openWith).not.toHaveBeenCalled();
    expect(mocks.openChatFile).toHaveBeenCalledWith("D:/docs/readme.md", { direct: true });
  });
});
