import { beforeEach, describe, expect, it, vi } from "vitest";

const homeDirMock = vi.hoisted(() => vi.fn<() => Promise<string>>());
vi.mock("@tauri-apps/api/path", () => ({ homeDir: homeDirMock }));
vi.mock("./log", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import {
  expandHomePath,
  expandHomePathSync,
  isHomeRelativePath,
  resetHomeDirCacheForTest,
} from "./homeDir";

describe("homeDir", () => {
  beforeEach(() => {
    resetHomeDirCacheForTest();
    homeDirMock.mockReset();
  });

  it("只把 `~`、`~/…` 与 `~\\…` 当主目录路径", () => {
    expect(isHomeRelativePath("~/a.md")).toBe(true);
    expect(isHomeRelativePath("~\\a.md")).toBe(true);
    expect(isHomeRelativePath("~")).toBe(true);
    expect(isHomeRelativePath("~other/a.md")).toBe(false);
    expect(isHomeRelativePath("src/~/a.md")).toBe(false);
    expect(isHomeRelativePath("C:\\Users\\a.md")).toBe(false);
  });

  it("Windows 主目录统一为反斜杠，`~/` 与 `~\\` 都能展开", async () => {
    homeDirMock.mockResolvedValue("C:\\Users\\wna");
    await expect(expandHomePath("~/Desktop/a.md")).resolves.toBe("C:\\Users\\wna\\Desktop\\a.md");
    await expect(expandHomePath("~\\Desktop\\a.md")).resolves.toBe("C:\\Users\\wna\\Desktop\\a.md");
    await expect(expandHomePath("~")).resolves.toBe("C:\\Users\\wna");
  });

  it("主目录缓存后可同步展开，只读取一次", async () => {
    homeDirMock.mockResolvedValue("/Users/wna/");
    expect(expandHomePathSync("~/x")).toBeNull();
    await expandHomePath("~/x");
    expect(expandHomePathSync("~/x")).toBe("/Users/wna/x");
    expect(expandHomePathSync("~")).toBe("/Users/wna");
    expect(expandHomePathSync("D:\\a.md")).toBe("D:\\a.md");
    expect(homeDirMock).toHaveBeenCalledTimes(1);
  });

  it("macOS 主目录（带尾斜杠、含空格的文件名）展开为 POSIX 路径", async () => {
    homeDirMock.mockResolvedValue("/Users/wna/");
    await expect(expandHomePath("~/Desktop/a b.md")).resolves.toBe("/Users/wna/Desktop/a b.md");
    expect(expandHomePathSync("/etc/hosts")).toBe("/etc/hosts");
  });

  it("读取失败时原样返回且下次重试", async () => {
    homeDirMock.mockRejectedValueOnce(new Error("denied")).mockResolvedValue("C:\\Users\\wna");
    await expect(expandHomePath("~/a.md")).resolves.toBe("~/a.md");
    await expect(expandHomePath("~/a.md")).resolves.toBe("C:\\Users\\wna\\a.md");
  });

  it("非主目录路径不读取主目录", async () => {
    await expect(expandHomePath("D:\\a.md")).resolves.toBe("D:\\a.md");
    expect(homeDirMock).not.toHaveBeenCalled();
  });
});
