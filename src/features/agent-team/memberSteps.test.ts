import { describe, expect, it } from "vitest";
import type { AgentFileOutput, ChatSegment } from "../../entities/chat/types";
import { processTurn } from "./memberSteps";
import { mergeOutputs } from "./officeOutputs";

function segment(
  id: string,
  turnId: string,
  seqNo: number,
  segType: ChatSegment["segType"],
  content: string,
): ChatSegment {
  return {
    id,
    threadId: "th",
    turnId,
    seqNo,
    createdAt: seqNo,
    role: "assistant",
    segType,
    content,
  };
}

describe("memberSteps", () => {
  it("只取这一次执行的片段，去掉最后那段结论", () => {
    const run = "th-w1-run";
    const segments = [
      segment("s1", run, 1, "thinking", "先读文件"),
      segment("s2", run, 2, "assistant_final", "结论"),
      segment("s3", "th-w2-run", 1, "thinking", "别的那次"),
    ];
    const turn = processTurn(segments, "th", "w1");
    expect(turn?.parts.map((part) => part.type)).toEqual(["thinking"]);
    expect(turn?.parts[0]).toMatchObject({ content: "先读文件" });
  });

  it("没有过程或只剩结论时为 null", () => {
    expect(processTurn([], "th", "w1")).toBeNull();
    const onlyAnswer = [segment("s1", "th-w1-run", 1, "assistant_final", "结论")];
    expect(processTurn(onlyAnswer, "th", "w1")).toBeNull();
  });
});

describe("mergeOutputs", () => {
  const file = (turnId: string, path: string, id?: string): AgentFileOutput => ({
    id,
    turnId,
    file_name: path,
    stored_path: path,
    file_size: 1,
  });

  it("同一轮同一路径只留库里那份，流式里新到的接在后面", () => {
    const stored = [file("a1", "/x.md", "o1")];
    const live = [file("a1", "/x.md"), file("a2", "/x.md"), file("a1", "/y.md")];
    expect(mergeOutputs(stored, live).map((o) => [o.turnId, o.stored_path, o.id])).toEqual([
      ["a1", "/x.md", "o1"],
      ["a2", "/x.md", undefined],
      ["a1", "/y.md", undefined],
    ]);
  });
});
