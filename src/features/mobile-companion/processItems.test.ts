import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import { fitProcess, processTurns, thinkingRunText, TURN_TOOL_LIMIT } from "./processItems";
import { messageWindow } from "./snapshot";

let seq = 0;
const seg = (partial: Partial<ChatSegment>): ChatSegment => ({
  id: `s${++seq}`,
  threadId: "t1",
  turnId: "turn-a",
  seqNo: seq,
  createdAt: 100 + seq,
  role: "assistant",
  segType: "assistant_final",
  content: "",
  ...partial,
});
const call = (id: string, toolName: string, input: object, extra: Partial<ChatSegment> = {}) =>
  seg({ segType: "tool_call", toolCallId: id, toolName, content: JSON.stringify(input), ...extra });
const result = (id: string, content = "ok") =>
  seg({ segType: "tool_result", toolCallId: id, content });

describe("process items", () => {
  it("interleaves thinking and tool calls with the replies, like the desktop turn", () => {
    const user = seg({ role: "user", segType: "user", turnId: "turn-u", content: "查一下" });
    const think = seg({ segType: "thinking", content: "先看" });
    const segments = [
      user,
      think,
      seg({ segType: "thinking", content: "配置" }),
      call("c1", "text_file", { action: "read", path: "/repo/src/app.ts", offset: 0, limit: 20 }),
      result("c1", "1|a\n2|b"),
      seg({ content: "读完了，开始跑" }),
      call("c2", "terminal", { action: "execute", command: "npm   test", action_name: "跑测试" }),
      call("c3", "todo_write", { todos: [] }),
      call("c4", "ask_user", { question: "?" }, { metadata: { hidden: true } }),
      call("c5", "take_screenshot", {}),
      result("c5"),
    ];
    const { messages } = messageWindow(segments);
    expect(messages.map((m) => m.kind ?? (m.is_user ? "user" : "text"))).toEqual([
      "user",
      "thinking",
      "tool",
      "text",
      "tool",
      "tool",
    ]);
    const [, thought, read, , run, shot] = messages;
    expect(thought).toMatchObject({ id: think.id, chars: 4, text: "" });
    expect(read).toMatchObject({ name: "text_file", explore: true, status: "ok" });
    expect(read.title).toContain("app.ts");
    expect(run).toMatchObject({ title: "跑测试 · npm test", explore: false, status: "running" });
    expect(shot).toMatchObject({ deliverable: true, explore: false });
    expect(messages.some((m) => "seq" in m)).toBe(false);
    expect(thinkingRunText(segments, think.id)).toBe("先看配置");
    expect(thinkingRunText(segments, user.id)).toBeNull();
  });

  it("shows search query and a short scope like the desktop row; read/search alternation all explore", () => {
    const segments = [
      call("r1", "text_file", { action: "read", path: "src/a.ts" }),
      result("r1", "1|a"),
      call("s1", "text_file", {
        action: "search",
        query: "TOOL_DEFS",
        path: "C:\\Users\\me\\other\\src\\tools\\definitions.ts",
      }),
      result("s1"),
      call("r2", "text_file", { action: "read", path: "src/b.ts" }),
      result("r2", "1|b"),
      call("g1", "grep", { pattern: "legacy" }),
      result("g1"),
    ];
    const [turn] = processTurns(segments);
    const tools = turn.filter((item) => item.kind === "tool");
    expect(tools.map((item) => item.kind === "tool" && item.explore)).toEqual([
      true,
      true,
      true,
      true,
    ]);
    const searchTitle = tools[1].kind === "tool" ? tools[1].title : "";
    expect(searchTitle).toContain("TOOL_DEFS · tools/definitions.ts");
    expect(searchTitle).not.toContain("C:\\Users");
    expect(tools[3].kind === "tool" && tools[3].title).toContain("legacy");
  });

  it("caps tools per turn and collapses older turns over budget into one count", () => {
    const many = Array.from({ length: TURN_TOOL_LIMIT + 5 }, (_, i) =>
      call(`m${i}`, "terminal", { command: `echo ${i}` }),
    );
    const [turn] = processTurns(many);
    expect(turn).toHaveLength(TURN_TOOL_LIMIT);
    expect(turn[0]).toMatchObject({ name: "more", count: 6, title: "另有 6 次工具调用" });

    const older = [call("o1", "terminal", { command: "a" }), call("o2", "web_search", {})];
    const newer = [
      seg({ role: "user", segType: "user", turnId: "u2", content: "再来" }),
      seg({ turnId: "turn-b", segType: "tool_call", toolCallId: "n1", toolName: "terminal" }),
    ];
    const turns = processTurns([...older, ...newer]);
    const fitted = fitProcess(turns, 0, 400);
    expect(fitted.map((item) => (item.kind === "tool" ? item.name : item.kind))).toEqual([
      "more",
      "terminal",
    ]);
    expect(fitted[0]).toMatchObject({ count: 2 });
  });
});
