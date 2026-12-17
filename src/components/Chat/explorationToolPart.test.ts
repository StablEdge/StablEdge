import { describe, expect, it } from "vitest";
import type { RenderTurn } from "../../entities/chat/renderTypes";
import { isExplorationToolPart, mergeAdjacentExplorationToolParts } from "./explorationToolPart";
import { countFoldToolCalls } from "../../features/chat/turn-fold/foldPlan";

type Part = RenderTurn["parts"][number];

const call = (id: string, toolName: string, input: object) => ({
  toolCallId: id,
  toolName,
  input: JSON.stringify(input),
  output: "ok",
});
const toolPart = (seqNo: number, ...toolCalls: ReturnType<typeof call>[]): Part => ({
  type: "tool_call",
  seqNo,
  toolCalls,
});
const read = (id: string) => call(id, "text_file", { action: "read", path: `${id}.ts` });
const search = (id: string) => call(id, "text_file", { action: "search", query: id });

describe("mergeAdjacentExplorationToolParts", () => {
  it("merges adjacent exploration tool parts into the first one, keeping its seqNo", () => {
    const parts = [toolPart(1, read("r1")), toolPart(2, search("s1")), toolPart(3, read("r2"))];
    const merged = mergeAdjacentExplorationToolParts(parts);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ type: "tool_call", seqNo: 1 });
    expect(isExplorationToolPart(merged[0])).toBe(true);
    // 合并不改变工具调用数：与折叠标题的计数同一口径。
    expect(countFoldToolCalls(merged)).toBe(countFoldToolCalls(parts));
  });

  it("does not merge across thinking or narration", () => {
    const parts: Part[] = [
      toolPart(1, read("r1")),
      { type: "thinking", seqNo: 2, content: "想想" } as Part,
      toolPart(3, search("s1")),
      { type: "output", seqNo: 4, content: "说明" } as Part,
      toolPart(5, read("r2")),
      toolPart(6, search("s2")),
    ];
    const merged = mergeAdjacentExplorationToolParts(parts);
    expect(merged.map((part) => part.seqNo)).toEqual([1, 2, 3, 4, 5]);
  });

  it("leaves non-exploration parts alone", () => {
    const shell = call("t1", "terminal", { action: "execute", command: "ls" });
    const parts = [toolPart(1, read("r1")), toolPart(2, shell), toolPart(3, search("s1"))];
    expect(mergeAdjacentExplorationToolParts(parts)).toEqual(parts);
  });
});
