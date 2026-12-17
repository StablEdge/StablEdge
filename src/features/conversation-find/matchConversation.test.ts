import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../entities/chat";
import { collectConversationMatches, createMatchCache } from "./matchConversation";
import { carryActiveIndex } from "./conversationFindStore";
import { foldCase, markdownToSearchText } from "./searchText";

function seg(
  partial: Partial<ChatSegment> & Pick<ChatSegment, "id" | "segType" | "content">,
): ChatSegment {
  return {
    threadId: "t1",
    turnId: "turn-1",
    seqNo: 1,
    createdAt: 1,
    role: partial.segType === "user" ? "user" : "assistant",
    ...partial,
  };
}

describe("collectConversationMatches", () => {
  it("只查用户消息与助手正文", () => {
    const segments = [
      seg({ id: "u1", segType: "user", content: "Hello World" }),
      seg({ id: "t1", segType: "thinking", content: "World hidden" }),
      seg({ id: "a1", segType: "assistant_final", content: "world peace" }),
    ];
    const hits = collectConversationMatches(segments, "world");
    expect(hits.map((h) => h.segmentId)).toEqual(["u1", "a1"]);
  });

  it("英文大小写不敏感", () => {
    const segments = [seg({ id: "u1", segType: "user", content: "Hello HELLO hello" })];
    expect(collectConversationMatches(segments, "hElLo")).toHaveLength(3);
  });

  it("中文没有词边界，按子串匹配", () => {
    const segments = [
      seg({ id: "a1", segType: "assistant_final", content: "对话内检索：检索框、检索结果" }),
    ];
    const hits = collectConversationMatches(segments, "检索");
    expect(hits).toHaveLength(3);
    expect(hits.map((h) => h.ordinal)).toEqual([0, 1, 2]);
  });

  it("同一条消息多处命中，计数与段内序号正确且不重叠", () => {
    const segments = [seg({ id: "a1", segType: "assistant_final", content: "aaaa" })];
    const hits = collectConversationMatches(segments, "aa");
    expect(hits).toHaveLength(2);
    expect(hits.map((h) => h.start)).toEqual([0, 2]);
  });

  it("剥掉 Markdown 语法：链接地址、围栏行不计入", () => {
    const content =
      "看 [文档](https://docs.example.com/docs) 和代码\n```docs\nconst docs = 1;\n```";
    const segments = [seg({ id: "a1", segType: "assistant_final", content })];
    // 可见文字只有链接文字里的「文档」与代码里的 docs。
    expect(collectConversationMatches(segments, "docs")).toHaveLength(1);
    expect(collectConversationMatches(segments, "文档")).toHaveLength(1);
  });

  it("空白关键词不查找", () => {
    const segments = [seg({ id: "u1", segType: "user", content: "x" })];
    expect(collectConversationMatches(segments, "   ")).toEqual([]);
  });

  it("流式追加后增量更新：未变化的段复用缓存，新命中追加在后", () => {
    const cache = createMatchCache();
    const done = seg({ id: "a1", segType: "assistant_final", content: "foo bar foo" });
    const first = collectConversationMatches(
      [done, seg({ id: "a2", segType: "assistant_final", content: "foo" })],
      "foo",
      cache,
    );
    expect(first).toHaveLength(3);
    const cachedRef = cache.get("a1")?.matches;
    const second = collectConversationMatches(
      [done, seg({ id: "a2", segType: "assistant_final", content: "foo, more foo" })],
      "foo",
      cache,
    );
    expect(second).toHaveLength(4);
    expect(cache.get("a1")?.matches).toBe(cachedRef);
  });
});

describe("carryActiveIndex", () => {
  const m = (segmentId: string, ordinal: number) => ({ segmentId, ordinal, start: 0, end: 1 });

  it("新命中进来时当前命中不跳", () => {
    const before = [m("a", 0), m("b", 0), m("b", 1)];
    const after = [m("a", 0), m("a", 1), m("b", 0), m("b", 1), m("c", 0)];
    expect(carryActiveIndex(before, 1, after)).toBe(2);
  });

  it("首次出结果时选第一个，全部消失时为 -1", () => {
    expect(carryActiveIndex([], -1, [m("a", 0)])).toBe(0);
    expect(carryActiveIndex([m("a", 0)], 0, [])).toBe(-1);
  });
});

describe("searchText", () => {
  it("foldCase 保持长度不变", () => {
    const text = "İstanbul ABC 中文";
    expect(foldCase(text)).toHaveLength(text.length);
    expect(foldCase("ABC")).toBe("abc");
  });

  it("markdownToSearchText 去掉强调与标题符号", () => {
    expect(markdownToSearchText("## 标题\n**粗体** 和 `code`")).toBe("标题\n粗体 和 code");
  });
});
