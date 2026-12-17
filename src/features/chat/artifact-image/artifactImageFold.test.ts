/**
 * 登记的图片把执行过程折叠在图片处断开（用户 11-18 补充）：前后原本该折叠的内容照样折叠，
 * 变成「折叠组 1 → 图片 → 折叠组 2」；图片在开头 / 结尾时那一侧不生成空折叠组，
 * 连续几张图挨在一起、中间不插空组；落库读回后切分结果相同。
 */
import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";
import { buildRenderTurns, createSegment } from "../../../stores/renderTurns";
import { buildTurnSegments, type TurnSegment } from "../turn-fold/foldPlan";

const TID = "thread-fold";
const TURN = "turn-assistant-fold";

let nextSeq = 1;

function seq(): number {
  nextSeq += 1;
  return nextSeq;
}

function text(content: string): ChatSegment[] {
  return [createSegment(TID, TURN, seq(), "assistant", "assistant_final", content)];
}

function shell(): ChatSegment[] {
  const extra = { toolName: "terminal", toolCallId: `call-sh-${nextSeq + 1}` };
  return [
    createSegment(TID, TURN, seq(), "assistant", "tool_call", '{"command":"ls"}', extra),
    createSegment(TID, TURN, seq(), "assistant", "tool_result", "ok", extra),
  ];
}

/** 一次登记：隐藏的调用段 + 结果段（结果里是宿主给的路径）。 */
function artifact(name: string, ext = "png"): ChatSegment[] {
  const extra = {
    toolName: "artifact_report",
    toolCallId: `call-art-${name}`,
    metadata: { hidden: true },
  };
  return [
    createSegment(TID, TURN, seq(), "assistant", "tool_call", `{"path":"${name}.${ext}"}`, extra),
    createSegment(
      TID,
      TURN,
      seq(),
      "assistant",
      "tool_result",
      `产出物已登记: ${name}\n路径: D:\\work\\${name}.${ext}`,
      extra,
    ),
  ];
}

function turnSegments(...groups: ChatSegment[][]): ChatSegment[] {
  return groups.flat();
}

/** 切分结果写成「kind:part 类型,…」，一眼看出哪些在折叠里。 */
function segmentShape(segment: TurnSegment): string {
  return `${segment.kind}:${segment.parts.map((part) => part.type).join(",")}`;
}

function foldShape(segments: ChatSegment[]): string[] {
  const [turn] = buildRenderTurns(segments);
  return buildTurnSegments(turn.parts).map(segmentShape);
}

const CASES: Array<{ name: string; segments: () => ChatSegment[]; shape: string[] }> = [
  {
    name: "图片在折叠组中间：前后各自折叠",
    segments: () =>
      turnSegments(text("开头"), shell(), shell(), artifact("a"), shell(), text("结尾")),
    shape: [
      "parts:output",
      "fold:tool_call",
      "parts:artifact_image",
      "fold:tool_call",
      "parts:output",
    ],
  },
  {
    name: "图片在折叠组开头：前面不生成空折叠组",
    segments: () => turnSegments(text("开头"), artifact("a"), shell(), shell(), text("结尾")),
    shape: ["parts:output,artifact_image", "fold:tool_call", "parts:output"],
  },
  {
    name: "图片在折叠组结尾：后面不生成空折叠组",
    segments: () => turnSegments(text("开头"), shell(), shell(), artifact("a"), text("结尾")),
    shape: ["parts:output", "fold:tool_call", "parts:artifact_image,output"],
  },
  {
    name: "连续多张图片挨在一起，中间不插空折叠组",
    segments: () =>
      turnSegments(
        text("开头"),
        shell(),
        artifact("a"),
        artifact("b"),
        artifact("c"),
        shell(),
        text("结尾"),
      ),
    shape: [
      "parts:output",
      "fold:tool_call",
      "parts:artifact_image,artifact_image,artifact_image",
      "fold:tool_call",
      "parts:output",
    ],
  },
  {
    name: "没有正文时同样断开，两端不留空组",
    segments: () => turnSegments(shell(), artifact("a"), shell()),
    shape: ["fold:tool_call", "parts:artifact_image", "fold:tool_call"],
  },
];

describe("登记图片在执行过程折叠里的位置", () => {
  for (const { name, segments, shape } of CASES) {
    it(name, () => {
      nextSeq = 0;
      expect(foldShape(segments())).toEqual(shape);
    });

    it(`${name}（落库读回后相同）`, () => {
      nextSeq = 0;
      const live = segments();
      const persisted = JSON.parse(JSON.stringify(live)) as ChatSegment[];
      expect(foldShape(persisted)).toEqual(shape);
      expect(buildRenderTurns(persisted)).toEqual(buildRenderTurns(live));
    });
  }

  it("不出图的登记（非图片）不断开折叠", () => {
    nextSeq = 0;
    const doc = artifact("a", "md");
    const segments = turnSegments(text("开头"), shell(), doc, shell(), text("结尾"));
    expect(foldShape(segments)).toEqual(["parts:output", "fold:tool_call", "parts:output"]);
  });
});
