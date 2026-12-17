import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../../../entities/chat/types";
import { parseInline } from "./inlineText";
import { findRevealSegment } from "./questionReveal";
import { questionNosOf } from "./questionModel";

function segment(id: string, turnId: string): ChatSegment {
  return {
    id,
    threadId: "m",
    turnId,
    seqNo: 1,
    createdAt: 1,
    role: "assistant",
    segType: "user",
    content: "",
  };
}

describe("parseInline", () => {
  it("只认反引号代码和 http(s) 链接，其余是纯文本", () => {
    expect(parseInline("先跑 `pg_dump` 再看 https://a.example/x，**不加粗**")).toEqual([
      { kind: "text", value: "先跑 " },
      { kind: "code", value: "pg_dump" },
      { kind: "text", value: " 再看 " },
      { kind: "link", value: "https://a.example/x" },
      { kind: "text", value: "，**不加粗**" },
    ]);
  });

  it("链接尾部的标点不算进链接；没有标记时整段原样", () => {
    expect(parseInline("见 http://a.example/b.")).toEqual([
      { kind: "text", value: "见 " },
      { kind: "link", value: "http://a.example/b" },
      { kind: "text", value: "." },
    ]);
    expect(parseInline("# 标题 <b>x</b>")).toEqual([{ kind: "text", value: "# 标题 <b>x</b>" }]);
    expect(parseInline("")).toEqual([]);
  });
});

describe("findRevealSegment", () => {
  const segments = [segment("s1", "t1"), segment("s2", "t2"), segment("s3", "t2")];

  it("段 id 命中且同轮时返回该段", () => {
    expect(findRevealSegment(segments, { threadId: "m", segmentId: "s3", turnId: "t2" })?.id).toBe(
      "s3",
    );
  });

  it("段 id 找不到时退到同轮任意一段", () => {
    expect(
      findRevealSegment(segments, { threadId: "m", segmentId: "gone", turnId: "t2" })?.id,
    ).toBe("s2");
  });

  it("段和轮都找不到时返回 null", () => {
    expect(
      findRevealSegment(segments, { threadId: "m", segmentId: "gone", turnId: "tx" }),
    ).toBeNull();
    expect(findRevealSegment(segments, { threadId: "m", segmentId: "gone" })).toBeNull();
  });
});

describe("questionNosOf", () => {
  it("取出每项的 no；形状不对时整体当没有", () => {
    expect(questionNosOf([{ no: "Q-1" }, { no: "Q-3" }])).toEqual(["Q-1", "Q-3"]);
    expect(questionNosOf([{ no: "Q-1" }, { id: "x" }])).toEqual([]);
    expect(questionNosOf("Q-1")).toEqual([]);
    expect(questionNosOf(undefined)).toEqual([]);
  });
});
