import { describe, expect, it } from "vitest";
import type { PortDefinition } from "../../../types/workflow";
import { CORE_NODE_DEFS } from "../nodes/defs/index";
import { canConnect, inferEdgeDataType, wouldCreateCycle } from "./connectionRules";

/**
 * 用**真实节点定义**验证连线规则，而不是构造出来的端口。
 *
 * 缘由：F1 期间差点把 `trigger` 判定挪到 `any` 全放行之前，纯类型单测全绿，但那会让
 * `start`（只输出 trigger）连不到 `code` / `end` / `delay`（输入口都是 any）——几乎每张图的
 * 第一条边。只有拿真定义连一遍才拦得住这类错误。
 */
function defOf(type: string) {
  const definition = CORE_NODE_DEFS.find((item) => item.type === type);
  if (!definition) throw new Error(`missing node def: ${type}`);
  return definition;
}

function outputOf(type: string, portId: string): PortDefinition {
  const found = defOf(type).outputs.find((item) => item.id === portId);
  if (!found) throw new Error(`missing output ${type}.${portId}`);
  return found;
}

function inputOf(type: string, portId: string): PortDefinition {
  const found = defOf(type).inputs.find((item) => item.id === portId);
  if (!found) throw new Error(`missing input ${type}.${portId}`);
  return found;
}

describe("canConnect on real node defs", () => {
  it("lets the start anchor reach every generic entry port", () => {
    for (const [type, portId] of [
      ["code", "input"],
      ["end", "result"],
      ["delay", "data"],
      ["human_review", "input"],
      ["condition", "data"],
    ] as const) {
      expect(
        canConnect(outputOf("start", "trigger"), inputOf(type, portId)),
        `start.trigger → ${type}.${portId}`,
      ).toBe(true);
    }
  });

  it("lets a condition branch gate a request through its trigger port", () => {
    expect(canConnect(outputOf("condition", "true"), inputOf("http_request", "trigger"))).toBe(
      true,
    );
    expect(canConnect(outputOf("condition", "false"), inputOf("text_input", "trigger"))).toBe(true);
  });

  it("still feeds a condition branch into a data port", () => {
    // 分支口的值是 condition 输入的原值透传，所以连数据口是正当用法。
    expect(canConnect(outputOf("condition", "true"), inputOf("llm", "context"))).toBe(true);
  });

  it("keeps llm json output usable as text and as an object", () => {
    expect(canConnect(outputOf("llm", "structured"), inputOf("llm", "context"))).toBe(true);
    expect(canConnect(outputOf("llm", "structured"), inputOf("llm", "data"))).toBe(true);
  });

  it("rejects a number where an object is expected", () => {
    expect(canConnect(outputOf("http_request", "status_code"), inputOf("llm", "data"))).toBe(false);
  });

  it("rejects plain text into a trigger port", () => {
    expect(canConnect(outputOf("text_input", "text"), inputOf("http_request", "trigger"))).toBe(
      false,
    );
  });

  it("rejects a trigger into a typed data port", () => {
    expect(canConnect(outputOf("start", "trigger"), inputOf("llm", "context"))).toBe(false);
  });

  it("refuses to connect a missing port", () => {
    expect(canConnect(undefined, inputOf("code", "input"))).toBe(false);
    expect(canConnect(outputOf("start", "trigger"), undefined)).toBe(false);
  });

  it("no longer exposes the dead exceeded branch on condition", () => {
    expect(defOf("condition").outputs.map((item) => item.id)).toEqual(["true", "false"]);
  });
});

describe("inferEdgeDataType", () => {
  it("takes the source port type and falls back to any", () => {
    expect(inferEdgeDataType(outputOf("http_request", "status_code"))).toBe("number");
    expect(inferEdgeDataType(outputOf("llm", "structured"))).toBe("object");
    expect(inferEdgeDataType(undefined)).toBe("any");
  });
});

describe("wouldCreateCycle", () => {
  it("detects a cycle only when the new edge closes one", () => {
    const edges = [
      { id: "1", source: "a", target: "b" },
      { id: "2", source: "b", target: "c" },
    ];
    expect(wouldCreateCycle("c", "a", edges)).toBe(true);
    expect(wouldCreateCycle("a", "c", edges)).toBe(false);
  });
});
