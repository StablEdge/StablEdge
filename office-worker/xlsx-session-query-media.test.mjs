import { describe, expect, it, vi } from "vitest";

// 只要 registerQueryKind；会话用假对象（readPart 先查 session.parts）。
const registered = new Map();
vi.mock("./xlsx-session-query.mjs", () => ({
  registerQueryKind: (kind, handler) => registered.set(kind, handler),
}));

const { MAX_MEDIA_BYTES } = await import("./xlsx-session-query-media.mjs");
const media = registered.get("media");

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);

function session(parts) {
  return { parts: new Map(Object.entries(parts)), zip: null };
}

describe("query media", () => {
  it("按文件头给 mime 并下发 base64", () => {
    const out = media(session({ "xl/media/image1.png": PNG }), { mediaId: "xl/media/image1.png" });
    expect(out).toEqual({
      mediaId: "xl/media/image1.png",
      mime: "image/png",
      base64: PNG.toString("base64"),
      byteSize: PNG.length,
      tooLarge: false,
    });
  });

  it("扩展名和内容不一致时以内容为准", () => {
    const out = media(session({ "xl/media/image2.png": JPEG }), { mediaId: "xl/media/image2.png" });
    expect(out.mime).toBe("image/jpeg");
  });

  it("认不出内容时按扩展名，EMF 照实给 mime", () => {
    const out = media(session({ "xl/media/image3.emf": Buffer.from([0, 0, 0, 0]) }), {
      mediaId: "xl/media/image3.emf",
    });
    expect(out.mime).toBe("image/x-emf");
  });

  it("超过上限不下发字节", () => {
    const big = Buffer.alloc(MAX_MEDIA_BYTES + 1);
    PNG.copy(big);
    const out = media(session({ "xl/media/big.png": big }), { mediaId: "xl/media/big.png" });
    expect(out).toMatchObject({ tooLarge: true, base64: "", byteSize: MAX_MEDIA_BYTES + 1 });
  });

  it("包里没有、路径越界都报 OP_INVALID", () => {
    const s = session({});
    expect(() => media(s, { mediaId: "xl/media/none.png" })).toThrow(/no part/);
    expect(() => media(s, { mediaId: "../secret.png" })).toThrow(/bad mediaId/);
    expect(() => media(s, { mediaId: "/xl/media/a.png" })).toThrow(/bad mediaId/);
    expect(() => media(s, {})).toThrow(/bad mediaId/);
  });
});
