import { describe, expect, it } from "vitest";
import {
  buildTurnSegments,
  countFoldThinking,
  countFoldToolCalls,
  type TurnPart,
} from "./foldPlan";

const text = (seqNo: number): TurnPart => ({ type: "output", seqNo, content: `正文${seqNo}` });
const think = (seqNo: number): TurnPart => ({ type: "thinking", seqNo, content: "想" });
const tool = (seqNo: number, toolName = "terminal", input = "{}"): TurnPart => ({
  type: "tool_call",
  seqNo,
  toolCalls: [{ toolCallId: `c${seqNo}`, toolName, input, output: "ok" }],
});
const plan = (seqNo: number): TurnPart =>
  ({ type: "plan", seqNo, plan: {} }) as unknown as TurnPart;

const shape = (parts: TurnPart[]) =>
  buildTurnSegments(parts).map((segment) => [
    segment.kind,
    segment.parts.map((part) => part.seqNo),
  ]);

describe("buildTurnSegments", () => {
  it("开头正文与结尾正文留在外面，中间的思考 / 工具 / 过程说明收进一个折叠", () => {
    expect(shape([text(1), think(2), tool(3), text(4), tool(5), think(6), text(7)])).toEqual([
      ["parts", [1]],
      ["fold", [2, 3, 4, 5, 6]],
      ["parts", [7]],
    ]);
  });

  it("没有工具调用时不折叠", () => {
    expect(shape([think(1), text(2)])).toEqual([["parts", [1, 2]]]);
  });

  it("以工具开头、以工具结尾（未写结论）时折叠覆盖到两端", () => {
    expect(shape([tool(1), text(2), tool(3)])).toEqual([["fold", [1, 2, 3]]]);
  });

  it("需要用户看见的卡片原地保留，把过程切成两段折叠", () => {
    expect(shape([text(1), tool(2), plan(3), tool(4), text(5)])).toEqual([
      ["parts", [1]],
      ["fold", [2]],
      ["parts", [3]],
      ["fold", [4]],
      ["parts", [5]],
    ]);
  });

  it("生成图片的工具调用不折叠", () => {
    expect(shape([text(1), tool(2), tool(3, "creative_image"), tool(4), text(5)])).toEqual([
      ["parts", [1]],
      ["fold", [2]],
      ["parts", [3]],
      ["fold", [4]],
      ["parts", [5]],
    ]);
  });

  it("批准了的安装 MCP 卡留在原处（下面还有信任并启用），其他已处理的确认卡照旧折叠", () => {
    const install = {
      subject: "mcp",
      preview_token: "tok-1",
      items: [{ name: "fs", command: "npx", args: [], env_names: [], source: "config", risk: [] }],
    };
    const permission = (seqNo: number, kind: string, status: "approved" | "denied"): TurnPart => ({
      type: "tool_permission",
      seqNo,
      approvalId: `a${seqNo}`,
      toolName: "mcp_install",
      toolInput: install,
      status,
      kind,
    });
    expect(
      shape([text(1), tool(2), permission(3, "ability_install", "approved"), tool(4), text(5)]),
    ).toEqual([
      ["parts", [1]],
      ["fold", [2]],
      ["parts", [3]],
      ["fold", [4]],
      ["parts", [5]],
    ]);
    expect(
      shape([text(1), tool(2), permission(3, "ability_install", "denied"), tool(4), text(5)]),
    ).toEqual([
      ["parts", [1]],
      ["fold", [2, 3, 4]],
      ["parts", [5]],
    ]);
    expect(
      shape([text(1), tool(2), permission(3, "mcp_tool", "approved"), tool(4), text(5)]),
    ).toEqual([
      ["parts", [1]],
      ["fold", [2, 3, 4]],
      ["parts", [5]],
    ]);
  });

  it("只有 todo_write 的段不单独成折叠", () => {
    expect(shape([text(1), tool(2, "todo_write"), text(3)])).toEqual([["parts", [1, 2, 3]]]);
  });

  it("工具数不计 todo_write", () => {
    expect(countFoldToolCalls([tool(1), tool(2, "todo_write"), tool(3)])).toBe(2);
  });

  it("推理段数按非空 thinking part 计，并随折叠段给出", () => {
    const empty: TurnPart = { type: "thinking", seqNo: 9, content: "  " };
    expect(countFoldThinking([think(1), tool(2), think(3), empty, text(4)])).toBe(2);
    const fold = buildTurnSegments([text(1), think(2), tool(3), think(4), tool(5), text(6)]).find(
      (segment) => segment.kind === "fold",
    );
    expect(fold).toMatchObject({ kind: "fold", toolCount: 2, thinkingCount: 2 });
  });
});
