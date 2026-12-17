import { beforeEach, describe, expect, it, vi } from "vitest";
import { addMediaToComposer, canAttachInlineMedia, remoteImageUrl } from "./mediaActions";
import { pathItem } from "./mediaSource";
import type { MediaItem } from "./mediaViewerTypes";

const host = vi.hoisted(() => ({ invoke: vi.fn(), deliver: vi.fn() }));

vi.mock("../../../i18n", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("../../../platform/log", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: host.invoke,
}));
vi.mock("../../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope-1" }));
vi.mock("../../../platform/localFileDrag", () => ({ deliverPathsToChat: host.deliver }));

const INLINE: MediaItem = {
  kind: "image",
  name: "chart.png",
  src: "data:image/png;base64,QUJD",
  sourceKey: "src:chart",
};

beforeEach(() => {
  host.invoke.mockReset().mockResolvedValue("C:\\conv\\t1\\chart.png");
  host.deliver.mockReset().mockReturnValue(true);
});

describe("addMediaToComposer", () => {
  it("delivers local files directly, like the file tree's add-to-chat", () => {
    expect(addMediaToComposer(pathItem("D:/a.png", "image"), "t1")).toBe(true);
    expect(host.deliver).toHaveBeenCalledWith(["D:/a.png"]);
    expect(host.invoke).not.toHaveBeenCalled();
  });

  it("stores an inline image in the thread's attachments before delivering it", async () => {
    await expect(addMediaToComposer(INLINE, "t1")).resolves.toBe(true);
    expect(host.invoke).toHaveBeenCalledWith("media_write_image", {
      base64Png: "QUJD",
      srcPath: null,
      destPath: null,
      threadId: "t1",
      fileName: "chart.png",
      scopeToken: "scope-1",
    });
    expect(host.deliver).toHaveBeenCalledWith(["C:\\conv\\t1\\chart.png"]);
  });

  it("returns false for inline images without a thread", () => {
    expect(addMediaToComposer(INLINE, null)).toBe(false);
    expect(canAttachInlineMedia(INLINE, null)).toBe(false);
    expect(canAttachInlineMedia(INLINE, "t1")).toBe(true);
    expect(host.invoke).not.toHaveBeenCalled();
  });
});

describe("remoteImageUrl", () => {
  it("accepts http(s) images and rejects data, blob and asset URLs", () => {
    expect(remoteImageUrl({ src: "https://example.com/a.png" })).toBe("https://example.com/a.png");
    expect(remoteImageUrl({ src: "data:image/png;base64,AA" })).toBeNull();
    expect(remoteImageUrl({ src: "blob:abc" })).toBeNull();
    expect(remoteImageUrl({ src: "https://asset.localhost/D%3A%2Fa.png" })).toBeNull();
    expect(remoteImageUrl({})).toBeNull();
  });
});
