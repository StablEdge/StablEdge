import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { XlsxQuery, XlsxQueryResult } from "../../../generated/commands";
import { XlsxMediaCache } from "./mediaCache";

const b64 = (n: number) => Buffer.alloc(n, 1).toString("base64");

function fakeSession(sizes: Record<string, { size: number; mime?: string; tooLarge?: boolean }>) {
  const query = vi.fn(async (q: XlsxQuery): Promise<XlsxQueryResult> => {
    if (q.kind !== "media") throw new Error("unexpected");
    const spec = sizes[q.mediaId];
    if (!spec) throw new Error("no part");
    return {
      kind: "media",
      mediaId: q.mediaId,
      mime: spec.mime ?? "image/png",
      base64: spec.tooLarge ? "" : b64(spec.size),
      byteSize: spec.size,
      tooLarge: spec.tooLarge ?? false,
    };
  });
  return { query };
}

let urls = 0;
beforeEach(() => {
  urls = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:${(urls += 1)}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("XlsxMediaCache", () => {
  it("并发取同一张只发一次请求", async () => {
    const session = fakeSession({ a: { size: 10 } });
    const cache = new XlsxMediaCache(session);
    const [x, y] = await Promise.all([cache.load("a"), cache.load("a")]);
    expect(session.query).toHaveBeenCalledTimes(1);
    expect(x).toEqual({ status: "ready", url: "blob:1", mime: "image/png" });
    expect(y).toBe(x);
  });

  it("太大、画不了、失败分别给状态", async () => {
    const session = fakeSession({
      big: { size: 99, tooLarge: true },
      emf: { size: 4, mime: "image/x-emf" },
    });
    const cache = new XlsxMediaCache(session);
    expect((await cache.load("big")).status).toBe("tooLarge");
    expect(await cache.load("emf")).toEqual({ status: "undrawable", mime: "image/x-emf" });
    expect((await cache.load("missing")).status).toBe("error");
  });

  it("超过上限淘汰最久没用、没在显示的，并 revoke", async () => {
    const session = fakeSession({ a: { size: 60 }, b: { size: 60 }, c: { size: 60 } });
    const cache = new XlsxMediaCache(session, 130);
    await cache.load("a");
    cache.retain("a");
    await cache.load("b");
    await cache.load("c");
    // a 在显示不淘汰；b 最久没用被淘汰
    expect(cache.peek("a")?.status).toBe("ready");
    expect(cache.peek("b")).toBeUndefined();
    expect(cache.peek("c")?.status).toBe("ready");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:2");
  });

  it("clear 后全部 revoke，再取会重新请求", async () => {
    const session = fakeSession({ a: { size: 10 } });
    const cache = new XlsxMediaCache(session);
    await cache.load("a");
    cache.clear();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:1");
    expect(cache.peek("a")).toBeUndefined();
    await cache.load("a");
    expect(session.query).toHaveBeenCalledTimes(2);
  });
});
