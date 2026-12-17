import { afterEach, describe, expect, it } from "vitest";
import { useEditorStore } from "../editorStore";
import type { EditorTab } from "../editorTabs";
import { createSegment } from "../renderTurns";
import { historyTailTurnId, latestTodos, openFilesForSend } from "./sendWorkspaceContext";

const TID = "thread-1";

function todoSegment(turnId: string, seqNo: number, todos: unknown[]) {
  return createSegment(TID, turnId, seqNo, "assistant", "todo_list", "", { metadata: { todos } });
}

describe("latestTodos", () => {
  it("reports the most recent todo list as content and status only", () => {
    const segments = [
      todoSegment("turn-a", 2, [
        { id: "t1", content: "旧清单", activeForm: "", status: "pending" },
      ]),
      createSegment(TID, "turn-b", 3, "assistant", "assistant_final", "好"),
      todoSegment("turn-c", 5, [
        { id: "t1", content: "读代码", activeForm: "读代码中", status: "completed" },
        { id: "t2", content: "改接口", activeForm: "改接口中", status: "in_progress" },
      ]),
    ];

    expect(latestTodos(segments)).toEqual([
      { content: "读代码", status: "completed" },
      { content: "改接口", status: "in_progress" },
    ]);
  });

  it("is empty when the thread never wrote todos", () => {
    expect(latestTodos([createSegment(TID, "turn-a", 1, "user", "user", "你好")])).toEqual([]);
  });
});

describe("historyTailTurnId", () => {
  it("is the turn of the latest assistant or tool segment", () => {
    const segments = [
      createSegment(TID, "turn-a", 1, "user", "user", "改一下"),
      createSegment(TID, "turn-b", 2, "assistant", "assistant_final", "好"),
      createSegment(TID, "turn-c", 4, "tool", "tool_result", "ok"),
      createSegment(TID, "turn-d", 5, "user", "user", "继续"),
    ];
    expect(historyTailTurnId(segments)).toBe("turn-c");
  });

  it("is undefined before the first reply", () => {
    expect(historyTailTurnId([createSegment(TID, "turn-a", 1, "user", "user", "你好")])).toBe(
      undefined,
    );
  });
});

describe("openFilesForSend", () => {
  const initial = useEditorStore.getState();
  afterEach(() => useEditorStore.setState(initial, true));

  it("lists file tabs in order and marks the active one", () => {
    const tabs = [
      { id: "home:main", kind: "home" },
      { id: "D:\\w\\a.ts", kind: "file", path: "D:\\w\\a.ts" },
      { id: "browser-1", kind: "browser", url: "https://example.com" },
      { id: "D:\\w\\b.ts", kind: "file", path: "D:\\w\\b.ts" },
    ] as unknown as EditorTab[];
    useEditorStore.setState({ tabs, activeKey: "D:\\w\\b.ts" });

    expect(openFilesForSend()).toEqual([
      { path: "D:\\w\\a.ts", focused: false },
      { path: "D:\\w\\b.ts", focused: true },
    ]);
  });
});
