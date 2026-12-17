import { afterEach, describe, expect, it, vi } from "vitest";
import {
  forgetWorkspaceFileCopy,
  matchWorkspaceFileCopy,
  rememberWorkspaceFileCopy,
} from "./workspaceFileClipboard";

function stubClipboard(writeText: (text: string) => Promise<void>) {
  vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn(writeText) } });
}

afterEach(() => {
  forgetWorkspaceFileCopy();
  vi.unstubAllGlobals();
});

describe("workspaceFileClipboard", () => {
  it("复制后写入路径文本，粘贴同一文本时还原成那批路径（兼容 CRLF）", async () => {
    stubClipboard(async () => {});
    await rememberWorkspaceFileCopy(["D:/a.txt", "D:/dir"]);
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("D:/a.txt\nD:/dir");
    expect(matchWorkspaceFileCopy("D:/a.txt\r\nD:/dir")).toEqual(["D:/a.txt", "D:/dir"]);
  });

  it("剪贴板已换成别的内容时按普通文本处理", async () => {
    stubClipboard(async () => {});
    await rememberWorkspaceFileCopy(["D:/a.txt"]);
    expect(matchWorkspaceFileCopy("别的文字")).toBeNull();
    expect(matchWorkspaceFileCopy("")).toBeNull();
  });

  it("复制路径等文本操作之后不再还原", async () => {
    stubClipboard(async () => {});
    await rememberWorkspaceFileCopy(["D:/a.txt"]);
    forgetWorkspaceFileCopy();
    expect(matchWorkspaceFileCopy("D:/a.txt")).toBeNull();
  });

  it("写入系统剪贴板失败时记录作废", async () => {
    stubClipboard(async () => {
      throw new Error("denied");
    });
    await rememberWorkspaceFileCopy(["D:/a.txt"]);
    expect(matchWorkspaceFileCopy("D:/a.txt")).toBeNull();
  });
});
