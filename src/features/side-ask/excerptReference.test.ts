import { describe, expect, it } from "vitest";
import {
  EXCERPT_BODY_MAX_CHARS,
  EXCERPT_MARKER_RE,
  excerptBody,
  parseExcerptMarker,
  serializeExcerptMarker,
  type ExcerptReference,
} from "./excerptReference";

const REF: ExcerptReference = {
  title: "架构<讨论>",
  threadId: "thread-1",
  segmentIds: ["u3", "a3"],
  turnCount: 1,
  chars: 12,
  text: "主进程 <只> 负责窗口\n第二行",
  before: "建议 <b>分三层",
  after: "前端只通过命令通信",
};

describe("excerpt marker", () => {
  it("carries the selected text without breaking the marker boundary", () => {
    const marker = serializeExcerptMarker(REF);
    expect(marker.match(EXCERPT_MARKER_RE)?.[0]).toBe(marker);
    expect(parseExcerptMarker(marker)).toMatchObject({
      threadId: "thread-1",
      segmentIds: ["u3", "a3"],
      text: "主进程 ＜只＞ 负责窗口\n第二行",
      before: "建议 ＜b＞分三层",
      title: "架构＜讨论＞",
    });
    expect(marker).toContain('"body_included":true');
  });

  it("leaves the text out once the selection reaches the limit", () => {
    const long = "字".repeat(EXCERPT_BODY_MAX_CHARS);
    expect(excerptBody(long)).toBe("");
    expect(excerptBody(` ${long.slice(1)} `)).toBe(long.slice(1));
    const marker = serializeExcerptMarker({ ...REF, chars: long.length, text: "" });
    expect(marker).toContain('"body_included":false');
    expect(parseExcerptMarker(marker)?.text).toBe("");
  });

  it("rejects malformed markers", () => {
    expect(parseExcerptMarker("<excerpt:not json>")).toBeNull();
    expect(parseExcerptMarker('<excerpt:{"title":"x"}>')).toBeNull();
  });
});
