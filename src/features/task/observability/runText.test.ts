import { describe, expect, it } from "vitest";
import { parseRunText, translateRunLogs, translateRunText, type RunTextTranslate } from "./runText";

const DICT: Record<string, string> = {
  "node.delay": "延时",
  "node.human_review": "人工确认",
  "engine.nodeDone": "{{label}} 完成（{{seconds}}s）",
  "engine.nodeStartWithLimit": "{{label}} 开始执行（超时上限 {{limit}}，来自{{source}}）",
  "engine.limitSource.config": "节点配置",
  "engine.nodeFailed": "{{label}} 失败（已运行 {{seconds}}s）：{{message}}",
  "hostRun.reviewRejected": "审核未通过",
  "hostRun.skipNeedsGui": "需要图形版：{{label}}（{{node}}）",
};

/** 按字典取文案并替换 `{{占位}}`；没登记的键原样返回。 */
const t: RunTextTranslate = (key, options) =>
  (DICT[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
    String(options?.[name] ?? `{{${name}}}`),
  );

describe("translateRunText", () => {
  it("maps nodeType to the node label", () => {
    const raw = JSON.stringify({
      textKey: "engine.nodeDone",
      params: { nodeType: "delay", seconds: "1.3" },
    });
    expect(translateRunText(raw, t)).toBe("延时 完成（1.3s）");
  });

  it("keeps an unknown node type as-is", () => {
    const raw = JSON.stringify({ textKey: "engine.nodeDone", params: { nodeType: "x_custom" } });
    expect(translateRunText(raw, t)).toBe("x_custom 完成（{{seconds}}s）");
  });

  it("translates *Key params and strips the suffix", () => {
    const raw = JSON.stringify({
      textKey: "engine.nodeStartWithLimit",
      params: { nodeType: "delay", limit: "600s", sourceKey: "engine.limitSource.config" },
    });
    expect(translateRunText(raw, t)).toBe("延时 开始执行（超时上限 600s，来自节点配置）");
  });

  it("translates nested texts and prefixes codes", () => {
    const raw = JSON.stringify({
      textKey: "engine.nodeFailed",
      params: {
        nodeType: "human_review",
        seconds: "2.0",
        message: { textKey: "hostRun.reviewRejected", code: "TASK_ENGINE_NODE_FAILED" },
      },
    });
    expect(translateRunText(raw, t)).toBe(
      "人工确认 失败（已运行 2.0s）：[TASK_ENGINE_NODE_FAILED] 审核未通过",
    );
  });

  it("prefixes the code of the outer text", () => {
    const raw = JSON.stringify({
      textKey: "hostRun.skipNeedsGui",
      params: { nodeType: "delay", node: "n1" },
      code: "TASK_SCHEDULE_NEEDS_GUI",
    });
    expect(translateRunText(raw, t)).toBe("[TASK_SCHEDULE_NEEDS_GUI] 需要图形版：延时（n1）");
  });

  it("returns legacy sentences and other JSON unchanged", () => {
    expect(translateRunText("上一次运行仍在进行，已跳过本次触发", t)).toBe(
      "上一次运行仍在进行，已跳过本次触发",
    );
    expect(translateRunText('{"result":1}', t)).toBe('{"result":1}');
    expect(translateRunText("{not json", t)).toBe("{not json");
    expect(translateRunText(null, t)).toBe("");
    expect(parseRunText('{"textKey":"a","params":[1]}')).toBeNull();
  });
});

describe("translateRunLogs", () => {
  it("translates each message and keeps the other fields", () => {
    const logs = translateRunLogs(
      [
        {
          timestamp: 1,
          level: "info",
          nodeId: "n1",
          message: JSON.stringify({ textKey: "hostRun.reviewRejected" }),
        },
        { timestamp: 2, level: "warn", nodeId: "n2", message: "plain" },
      ],
      t,
    );
    expect(logs.map((entry) => entry.message)).toEqual(["审核未通过", "plain"]);
    expect(logs[1]).toMatchObject({ timestamp: 2, level: "warn", nodeId: "n2" });
  });
});
