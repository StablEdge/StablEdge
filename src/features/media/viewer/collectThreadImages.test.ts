import { describe, expect, it } from "vitest";
import type { AgentFileOutput, RenderTurn } from "../../../entities/chat/renderTypes";
import type { ChatSegment } from "../../../entities/chat/types";
import { serializeFileMarker } from "../../../components/Chat/chatInput/fileMarker";
import { SUBAGENT_WAKE_MARKER } from "../../background-subagents/subagentWakeText";
import { collectThreadImages, peerBubbleSegmentIds } from "./collectThreadImages";

type Part = RenderTurn["parts"][number];

function userTurn(turnId: string, text: string, userSegmentId?: string): RenderTurn {
  return {
    turnId,
    role: "user",
    createdAt: 0,
    endedAt: 0,
    userText: text,
    userSegmentId,
    parts: [],
    toolCalls: [],
  };
}

function assistantTurn(turnId: string, parts: Part[]): RenderTurn {
  return { turnId, role: "assistant", createdAt: 0, endedAt: 0, parts, toolCalls: [] };
}

function output(content: string): Part {
  return { type: "output", content, seqNo: 0 };
}

function analyze(path: string): Part {
  return {
    type: "tool_call",
    seqNo: 0,
    toolCalls: [{ toolCallId: path, toolName: "analyze_image", input: JSON.stringify({ path }) }],
  };
}

function creative(path: string, input: Record<string, unknown>): Part {
  return {
    type: "tool_call",
    seqNo: 0,
    toolCalls: [
      {
        toolCallId: `creative-${path}`,
        toolName: "creative_image",
        input: JSON.stringify(input),
        output: `已生成 1 张图片。\n路径: ${path}`,
      },
    ],
  };
}

function marker(path: string): string {
  return serializeFileMarker({ id: path, name: path.split("/").pop() ?? path, path });
}

function fileOutput(stored_path: string, turnId?: string): AgentFileOutput {
  return { file_name: stored_path.split("/").pop() ?? "", stored_path, file_size: 1, turnId };
}

function keys(turns: RenderTurn[], options?: Parameters<typeof collectThreadImages>[1]) {
  return collectThreadImages(turns, options).map((item) => item.path ?? item.src);
}

describe("collectThreadImages", () => {
  it("orders attachments, content, tool images, then the turn's artifacts", () => {
    const turns = [
      userTurn("t1", `看图 ${marker("D:/u.png")} ${marker("D:/doc.pdf")}`),
      assistantTurn("t1", [output("![a](D:/c.png)"), analyze("D:/tool.png")]),
      userTurn("t2", "下一轮"),
      assistantTurn("t2", [output("![b](D:/d.png)")]),
    ];
    const fileOutputs = [fileOutput("D:/art.png", "t1"), fileOutput("D:/art.txt", "t1")];
    expect(keys(turns, { fileOutputs })).toEqual([
      "D:/u.png",
      "D:/c.png",
      "D:/tool.png",
      "D:/art.png",
      "D:/d.png",
    ]);
  });

  it("skips bubble turns (peer messages and subagent wakes)", () => {
    const segments = [
      {
        id: "s1",
        role: "user",
        metadata: { peerMessages: [{ id: "m", from_thread_id: "x", body: "b" }] },
      },
      { id: "s2", role: "user", metadata: {} },
    ] as unknown as ChatSegment[];
    const bubbleSegmentIds = peerBubbleSegmentIds(segments);
    expect([...bubbleSegmentIds]).toEqual(["s1"]);
    const turns = [
      userTurn("t1", marker("D:/peer.png"), "s1"),
      userTurn("t2", `${SUBAGENT_WAKE_MARKER}\n${marker("D:/wake.png")}`),
      userTurn("t3", marker("D:/mine.png"), "s2"),
    ];
    expect(keys(turns, { bubbleSegmentIds })).toEqual(["D:/mine.png"]);
  });

  it("dedupes by normalized path and appends artifacts without a turn last", () => {
    const turns = [
      assistantTurn("t1", [output("![a](D:/A.png)\n![b](d:\\a.png)")]),
      assistantTurn("t2", [output("![c](D:/c.png)")]),
    ];
    const fileOutputs = [
      fileOutput("D:/orphan.png"),
      fileOutput("rel/relative.png", "t1"),
      fileOutput("D:/late.png", "missing-turn"),
    ];
    expect(keys(turns, { fileOutputs })).toEqual([
      "D:/A.png",
      "D:/c.png",
      "D:/late.png",
      "D:/orphan.png",
    ]);
  });

  it("creative_image results carry the prompt and model; other images do not", () => {
    const turns = [
      assistantTurn("t1", [
        analyze("D:/ref.png"),
        creative("D:/gen.png", { prompt: "橘猫", model: "Seedream 4.0" }),
        creative("D:/plain.png", { prompt: "狗" }),
        creative("D:/empty.png", { prompt: "", model: "Seedream 4.0" }),
      ]),
    ];
    const items = collectThreadImages(turns);
    expect(items.map((item) => item.path)).toEqual([
      "D:/ref.png",
      "D:/gen.png",
      "D:/plain.png",
      "D:/empty.png",
    ]);
    expect(items.map((item) => item.caption)).toEqual([
      undefined,
      { prompt: "橘猫", model: "Seedream 4.0" },
      { prompt: "狗" },
      undefined,
    ]);
  });

  it("keeps the first position on duplicates but takes the caption from the creative item", () => {
    const turns = [
      assistantTurn("t1", [
        output("![成图](D:/gen.png)"),
        creative("D:/gen.png", { prompt: "橘猫", model: "m" }),
      ]),
    ];
    const items = collectThreadImages(turns);
    expect(items).toHaveLength(1);
    expect(items[0].caption).toEqual({ prompt: "橘猫", model: "m" });
  });

  it("does not expand subagent worker groups", () => {
    const group = { type: "worker_group", seqNo: 0, workerGroup: {} } as unknown as Part;
    expect(keys([assistantTurn("t1", [group])])).toEqual([]);
  });
});
