import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const homeDirMock = vi.hoisted(() => vi.fn<() => Promise<string>>());
vi.mock("@tauri-apps/api/path", () => ({ homeDir: homeDirMock }));

import { resetHomeDirCacheForTest } from "../../../platform/homeDir";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import { mediaClipboardPath, mediaClipboardPathSync } from "./mediaClipboardPath";

const originalWorkspace = useWorkspaceStore.getState();

function setWorkspaceRoot(path: string | null) {
  useWorkspaceStore.setState({
    state: (path
      ? { active_workspace: { uuid: "ws", path, kind: "local" }, projects_home: null }
      : { active_workspace: null, projects_home: null }) as never,
  });
}

beforeEach(() => {
  homeDirMock.mockReset();
  resetHomeDirCacheForTest();
  setWorkspaceRoot("D:\\proj");
});

afterEach(() => {
  useWorkspaceStore.setState(originalWorkspace, true);
});

describe("mediaClipboardPathSync (Windows sources)", () => {
  it.each([
    ["plain absolute path", "D:\\proj\\shots\\a.png", "D:\\proj\\shots\\a.png"],
    [
      "forward-slash drive path from tool output",
      "C:/conv/t/out/creative-image-1.png",
      "C:\\conv\\t\\out\\creative-image-1.png",
    ],
    ["canonicalize verbatim prefix", "\\\\?\\D:\\proj\\shot.png", "D:\\proj\\shot.png"],
    ["verbatim UNC prefix", "\\\\?\\UNC\\server\\share\\a.png", "\\\\server\\share\\a.png"],
    ["file URL", "file:///D:/My%20Pics/%E5%9B%BE.png", "D:\\My Pics\\图.png"],
    ["Windows asset URL", "http://asset.localhost/D%3A%5Cproj%5Ca.png", "D:\\proj\\a.png"],
    [
      "https asset URL with query",
      "https://asset.localhost/D%3A%2Fproj%2Fa.png?v=1",
      "D:\\proj\\a.png",
    ],
    ["URL-encoded drive path", "D%3A%5Cproj%5C%E5%9B%BE.png", "D:\\proj\\图.png"],
    ["slash before drive", "/D:/proj/a.png", "D:\\proj\\a.png"],
    ["workspace-relative tool input", "shots/a.png", "D:\\proj\\shots\\a.png"],
    ["dot-relative tool input", "./out\\b.png", "D:\\proj\\out\\b.png"],
  ])("%s", (_label, raw, expected) => {
    expect(mediaClipboardPathSync(raw)).toBe(expected);
  });

  it("keeps a literal % in an already absolute file name", () => {
    expect(mediaClipboardPathSync("D:/proj/100%25 done.png")).toBe("D:\\proj\\100%25 done.png");
  });

  it("returns a relative path as-is when there is no workspace root", () => {
    setWorkspaceRoot(null);
    expect(mediaClipboardPathSync("shots/a.png")).toBe("shots/a.png");
  });
});

describe("mediaClipboardPathSync (macOS sources)", () => {
  beforeEach(() => setWorkspaceRoot("/Users/me/proj"));

  it.each([
    ["POSIX absolute path", "/Users/me/Pictures/a.png", "/Users/me/Pictures/a.png"],
    ["macOS asset URL", "asset://localhost/%2FUsers%2Fme%2F%E5%9B%BE.png", "/Users/me/图.png"],
    ["file URL", "file:///Users/me/My%20Pics/a.png", "/Users/me/My Pics/a.png"],
    ["workspace-relative", "out/a.png", "/Users/me/proj/out/a.png"],
  ])("%s", (_label, raw, expected) => {
    expect(mediaClipboardPathSync(raw)).toBe(expected);
  });
});

describe("home-relative paths", () => {
  it("defers to the async variant until the home dir is known, then expands with native separators", async () => {
    homeDirMock.mockResolvedValue("C:\\Users\\me");
    expect(mediaClipboardPathSync("~/Desktop/a.png")).toBeNull();
    await expect(mediaClipboardPath("~/Desktop/a.png")).resolves.toBe(
      "C:\\Users\\me\\Desktop\\a.png",
    );
    // 主目录已缓存：同步就能还原。
    expect(mediaClipboardPathSync("~\\Desktop\\b.png")).toBe("C:\\Users\\me\\Desktop\\b.png");
  });

  it("keeps the ~ path when the home dir cannot be read", async () => {
    homeDirMock.mockRejectedValue(new Error("no home"));
    await expect(mediaClipboardPath("~/a.png")).resolves.toBe("~/a.png");
  });
});
