import { describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";

const segments: ChatSegment[] = [
  {
    id: "u1",
    segType: "user",
    role: "user",
    content: "<file:tf-1|a.png|/conv/in/a.png> <file:tf-2|b.txt|/conv/in/b.txt>\n看看",
  } as ChatSegment,
];
let sourceSize = 3;
const read = vi.fn(async (cmd: string, args: { path: string }) => {
  if (cmd === "fs_stat") return { size: sourceSize, is_file: true };
  if (cmd === "fs_read_as_data_url") return "data:image/png;base64,AAAA";
  throw new Error(`unexpected command ${cmd} ${args.path}`);
});

vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => ({ ensureThreadHydrated: async () => undefined }) },
}));
vi.mock("../../platform/invoke", () => ({
  invokeCmd: (cmd: string, args: { path: string }) => read(cmd, args),
}));
vi.mock("./bridgeView", () => ({
  findThread: (id: string) => (id === "t1" ? { id } : undefined),
  segmentsOf: () => segments,
}));

const { handlePreview, PREVIEW_DEFAULT_MAX, PREVIEW_MAX_BASE64, PREVIEW_SOURCE_MAX_BYTES } =
  await import("./bridgePreview");
const { composeContent } = await import("./bridgeSend");

describe("attachment.preview", () => {
  const encode = vi.fn(async (_url: string, max: number) => ({
    mime: "image/jpeg" as const,
    data: "/9j/",
    width: max,
    height: max / 2,
  }));
  const ask = (body: Record<string, unknown>) =>
    handlePreview({ conversation_id: "t1", message_id: "u1", ...body }, encode);

  it("encodes the stored image of that index", async () => {
    expect(await ask({ index: 0 })).toEqual({
      ok: true,
      body: { mime: "image/jpeg", data: "/9j/", width: PREVIEW_DEFAULT_MAX, height: 400 },
    });
    // 原图而不是长边 ≤512 的桌面缩略图：手机要 800～1600。
    expect(read).toHaveBeenLastCalledWith("fs_read_as_data_url", { path: "/conv/in/a.png" });
    expect(read).not.toHaveBeenCalledWith("fs_read_image_thumbnail", expect.anything());
    expect(encode).toHaveBeenLastCalledWith("data:image/png;base64,AAAA", 800, PREVIEW_MAX_BASE64);
    await ask({ index: 0, max: 99_999 });
    expect(encode.mock.calls.at(-1)?.[1]).toBe(1600);
  });

  it("refuses source images over the 10 MB cap without reading them", async () => {
    read.mockClear();
    sourceSize = PREVIEW_SOURCE_MAX_BYTES + 1;
    try {
      expect(await ask({ index: 0 })).toMatchObject({ code: "not_found" });
      expect(read).not.toHaveBeenCalledWith("fs_read_as_data_url", expect.anything());
    } finally {
      sourceSize = 3;
    }
  });

  it("rejects non-images, missing indexes and messages", async () => {
    expect(await ask({ index: 1 })).toMatchObject({ code: "bad_request", message: "not an image" });
    expect(await ask({ index: 2 })).toMatchObject({ code: "not_found" });
    expect(await ask({ index: "0" })).toMatchObject({ code: "bad_request" });
    expect(await ask({ index: 0, message_id: "nope" })).toMatchObject({ code: "not_found" });
    expect(await ask({ index: 0, conversation_id: "nope" })).toMatchObject({ code: "not_found" });
  });
});

describe("composeContent", () => {
  const attached = {
    markers: ["<file:tf-a|a.png|/p/a.png>", "<file:tf-b|b.txt|/p/b.txt>"],
    byId: new Map([
      ["mf-a", "<file:tf-a|a.png|/p/a.png>"],
      ["mf-b", "<file:tf-b|b.txt|/p/b.txt>"],
    ]),
  };
  it("places files inline, unplaced ones and the quote on the first line", () => {
    expect(composeContent("看<file:mf-a>", '<conversation:["x","t"]>', attached)).toBe(
      '<conversation:["x","t"]> <file:tf-b|b.txt|/p/b.txt>\n看<file:tf-a|a.png|/p/a.png>',
    );
    expect(
      composeContent("接着做", '<conversation:["x","t"]>', { markers: [], byId: new Map() }),
    ).toBe('<conversation:["x","t"]>\n接着做');
  });

  it("keeps the edited message's files only where they are referenced", () => {
    const kept = new Map([
      ["0", "<file:tf-old|o.png|/p/o.png>"],
      ["tf-old", "<file:tf-old|o.png|/p/o.png>"],
    ]);
    const none = { markers: [], byId: new Map<string, string>() };
    expect(composeContent("<file:0>\n改一下", "", none, kept)).toBe(
      "<file:tf-old|o.png|/p/o.png>\n改一下",
    );
    expect(composeContent("<file:tf-old> x", "", none, kept)).toBe(
      "<file:tf-old|o.png|/p/o.png> x",
    );
    expect(composeContent("去掉图", "", none, kept)).toBe("去掉图");
  });
});
