import { describe, expect, it } from "vitest";
import type { RenderTurn } from "../../../entities/chat/types";
import { dedupeArtifactImageTurn, imagePathKey } from "./dedupeArtifactImages";

type Part = RenderTurn["parts"][number];

const DESIGN = "D:\\work\\design.png";

function turnOf(parts: Part[]): RenderTurn {
  return {
    turnId: "turn-dedupe",
    role: "assistant",
    createdAt: 1,
    endedAt: 1,
    parts,
    toolCalls: [],
  };
}

function toolCall(seqNo: number, toolName: string, input: string, output: string): Part {
  const call = { toolCallId: `c${seqNo}`, toolName, input, output };
  return { type: "tool_call", seqNo, toolCalls: [call] };
}

function artifact(seqNo: number, paths: string[]): Part {
  return { type: "artifact_image", seqNo, toolCallId: `a${seqNo}`, paths };
}

const creative = (seqNo: number, path: string) =>
  toolCall(seqNo, "creative_image", '{"prompt":"猫"}', `已生成 1 张图片\n路径: ${path}`);

function artifactPaths(turn: RenderTurn): string[][] {
  return turn.parts.flatMap((part) => (part.type === "artifact_image" ? [part.paths] : []));
}

describe("dedupeArtifactImageTurn", () => {
  it("与本轮生图结果同一路径：登记那一处不再出图，空 part 整个去掉", () => {
    const turn = turnOf([creative(1, DESIGN), artifact(3, [DESIGN])]);
    const next = dedupeArtifactImageTurn(turn);
    expect(next.parts.map((part) => part.type)).toEqual(["tool_call"]);
  });

  it("与截图同一路径同样去重；大小写、分隔符、扩展长度前缀不同也认作同一张", () => {
    const shot = toolCall(1, "take_screenshot", "{}", "截图完成\n路径: d:/work/design.png");
    const turn = turnOf([shot, artifact(3, ["\\\\?\\D:\\WORK\\design.png"])]);
    expect(artifactPaths(dedupeArtifactImageTurn(turn))).toEqual([]);
  });

  it("只去掉重复的那张，其余照常出图", () => {
    const other = "D:\\work\\other.png";
    const turn = turnOf([creative(1, DESIGN), artifact(3, [DESIGN, other])]);
    expect(artifactPaths(dedupeArtifactImageTurn(turn))).toEqual([[other]]);
  });

  it("同一路径登记两次只在第一次出图", () => {
    const turn = turnOf([artifact(2, [DESIGN]), artifact(5, [DESIGN])]);
    const next = dedupeArtifactImageTurn(turn);
    expect(next.parts.map((part) => part.seqNo)).toEqual([2]);
  });

  it("view_image 会被折叠，看过的图登记后仍然出图", () => {
    const viewed = toolCall(1, "view_image", '{"paths":["D:/work/design.png"]}', "");
    const turn = turnOf([viewed, artifact(3, [DESIGN])]);
    expect(dedupeArtifactImageTurn(turn)).toBe(turn);
  });

  it("没有重复时原样返回同一个对象（memo 不失效）", () => {
    const turn = turnOf([creative(1, "D:\\work\\cat.png"), artifact(3, [DESIGN])]);
    expect(dedupeArtifactImageTurn(turn)).toBe(turn);
    const plain = turnOf([creative(1, DESIGN)]);
    expect(dedupeArtifactImageTurn(plain)).toBe(plain);
  });
});

describe("imagePathKey", () => {
  it("去掉扩展长度前缀，统一分隔符与大小写", () => {
    expect(imagePathKey(" \\\\?\\C:\\A\\B.PNG ")).toBe("c:/a/b.png");
    expect(imagePathKey("C:/a/b.png")).toBe("c:/a/b.png");
  });
});
