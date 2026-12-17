import { describe, expect, it, vi } from "vitest";

import { CMD } from "../platform/commands";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
}));

import { getLocalFileUrl, isLocalPath } from "./localFileUrl";

describe("localFileUrl", () => {
  it("reads via Host command instead of HTTP loopback", async () => {
    invokeCmdMock.mockResolvedValueOnce("data:image/png;base64,abc");

    const src = await getLocalFileUrl("D:/workspace/out.png");
    expect(src).toBe("data:image/png;base64,abc");
    expect(src).not.toContain("127.0.0.1");
    expect(src).not.toContain("localhost:");
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.FS_READ_AS_DATA_URL, {
      path: "D:/workspace/out.png",
    });
  });

  it("keeps local path detection unchanged", () => {
    expect(isLocalPath("D:/workspace/out.png")).toBe(true);
    expect(isLocalPath("/tmp/out.png")).toBe(true);
    expect(isLocalPath("https://example.com/out.png")).toBe(false);
  });
});
