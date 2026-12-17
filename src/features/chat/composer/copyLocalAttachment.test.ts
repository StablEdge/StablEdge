import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
const scope = vi.hoisted(() => ({ token: "scope-1" as string | null }));

vi.mock("../../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../../platform/accountScope", () => ({
  requireAccountScopeToken: () => {
    if (!scope.token) throw new Error("ACCOUNT_SCOPE_TOKEN_UNAVAILABLE");
    return scope.token;
  },
}));

import { copyLocalAttachment } from "./copyLocalAttachment";
import { attachFiles } from "../../mobile-companion/bridgeSend";

const RECORD = {
  id: "tf-1",
  stored_path: "D:/conv/t1/in/tf-1.png",
  stored_name: "tf-1.png",
  is_image: true,
  thumbnail_data_url: "",
};

describe("copyLocalAttachment（Q161⑧）", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    invokeCmd.mockResolvedValue(RECORD);
    scope.token = "scope-1";
  });

  it("passes the account scope token to chat_attachment_copy_local", async () => {
    await expect(copyLocalAttachment("D:/x/a.png", "a.png", "t1")).resolves.toEqual(RECORD);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.CHAT_ATTACHMENT_COPY_LOCAL, {
      originalPath: "D:/x/a.png",
      originalName: "a.png",
      threadId: "t1",
      scopeToken: "scope-1",
    });
  });

  it("does not call the host when no scope token is available", async () => {
    scope.token = null;
    await expect(copyLocalAttachment("D:/x/a.png", "a.png", "t1")).rejects.toThrow(
      "ACCOUNT_SCOPE_TOKEN_UNAVAILABLE",
    );
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("mobile attachFiles copies through the scoped command", async () => {
    const file = { file_id: "mf-1", name: "a.png", mime: "image/png", size: 3, path: "/in/a.png" };
    const attached = await attachFiles("t1", [file]);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.CHAT_ATTACHMENT_COPY_LOCAL, {
      originalPath: "/in/a.png",
      originalName: "a.png",
      threadId: "t1",
      scopeToken: "scope-1",
    });
    expect(attached.images).toEqual([
      { path: RECORD.stored_path, name: "a.png", mime_type: "image/png" },
    ]);
  });
});
