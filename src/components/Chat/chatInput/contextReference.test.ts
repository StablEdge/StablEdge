import { describe, expect, it } from "vitest";
import {
  CONTEXT_REF_MARKER_RE,
  CONTEXT_REF_TITLE_MAX_CHARS,
  buildContextReference,
  parseContextRef,
  parseContextRefMarker,
  serializeContextRef,
  serializeContextRefMarker,
} from "./contextReference";

describe("contextReference", () => {
  it("builds a conversation reference and round-trips it through the marker", () => {
    const ref = buildContextReference({
      kind: "conversation",
      title: "登录页重构讨论",
      target: "thread-1234",
    });
    expect(ref).not.toBeNull();
    const marker = serializeContextRefMarker(ref!);
    expect(marker).toBe('<conversation:["登录页重构讨论","thread-1234"]>');
    expect(CONTEXT_REF_MARKER_RE.test(marker)).toBe(true);

    const parsed = parseContextRefMarker(marker);
    expect(parsed).toMatchObject({
      kind: "conversation",
      title: "登录页重构讨论",
      target: "thread-1234",
    });
  });

  it("uses distinct marker tags per kind", () => {
    const page = buildContextReference({
      kind: "web_page",
      title: "Example",
      target: "https://example.com/a?b=1",
      icon: "data:image/png;base64,AAA",
    })!;
    const worker = buildContextReference({
      kind: "sub_agent",
      title: "抓取竞品价格",
      target: "worker-9",
    })!;
    expect(serializeContextRefMarker(page)).toBe('<page:["Example","https://example.com/a?b=1"]>');
    expect(serializeContextRefMarker(worker)).toBe('<subagent:["抓取竞品价格","worker-9"]>');
    // favicon 只用于展示，不进 marker。
    expect(serializeContextRefMarker(page)).not.toContain("base64");
    expect(parseContextRefMarker(serializeContextRefMarker(page))?.kind).toBe("web_page");
    expect(parseContextRefMarker(serializeContextRefMarker(worker))?.kind).toBe("sub_agent");
  });

  it("sanitizes angle brackets and whitespace so a title cannot break the marker boundary", () => {
    const ref = buildContextReference({
      kind: "conversation",
      title: "a <b>\n  c",
      target: "thread-x",
    })!;
    expect(ref.title).toBe("a _b_ c");
    const marker = serializeContextRefMarker(ref);
    expect(marker.match(/>/g)).toHaveLength(1);
    expect(parseContextRefMarker(marker)?.title).toBe("a _b_ c");
  });

  it("clamps over-long titles and falls back to the target when the title is empty", () => {
    const long = "标".repeat(CONTEXT_REF_TITLE_MAX_CHARS + 40);
    const ref = buildContextReference({ kind: "web_page", title: long, target: "https://x.y" })!;
    expect(ref.title.length).toBe(CONTEXT_REF_TITLE_MAX_CHARS + 1);
    expect(ref.title.endsWith("…")).toBe(true);

    const untitled = buildContextReference({ kind: "web_page", title: "", target: "https://x.y" })!;
    expect(untitled.title).toBe("https://x.y");
  });

  it("rejects empty targets and malformed markers", () => {
    expect(buildContextReference({ kind: "conversation", title: "t", target: "  " })).toBeNull();
    expect(parseContextRefMarker("<conversation:not-json>")).toBeNull();
    expect(parseContextRefMarker('<conversation:["only-one"]>')).toBeNull();
    expect(parseContextRefMarker('<conversation:["t",""]>')).toBeNull();
    expect(parseContextRefMarker('<unknown:["t","x"]>')).toBeNull();
    expect(parseContextRefMarker("plain text")).toBeNull();
  });

  it("round-trips chip data JSON and regenerates a missing id", () => {
    const ref = buildContextReference({ kind: "sub_agent", title: "t", target: "w-1" })!;
    expect(parseContextRef(serializeContextRef(ref))).toEqual(ref);
    const withoutId = parseContextRef(JSON.stringify({ kind: "web_page", target: "https://a.b" }));
    expect(withoutId?.id).toMatch(/^ctx-/);
    expect(withoutId?.title).toBe("https://a.b");
    expect(parseContextRef(JSON.stringify({ kind: "nope", target: "x" }))).toBeNull();
    expect(parseContextRef("{")).toBeNull();
  });
});
