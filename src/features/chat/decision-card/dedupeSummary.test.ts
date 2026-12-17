import { describe, expect, it } from "vitest";
import { dedupeSummary, dedupeSummaryNode } from "./dedupeSummary";

describe("dedupeSummary", () => {
  it("摘要开头复述标题且紧跟分隔符时去掉复述", () => {
    expect(dedupeSummary("修改记忆", "修改记忆：项目约定")).toBe("项目约定");
    expect(dedupeSummary("修改记忆", "修改记忆: 项目约定")).toBe("项目约定");
    expect(dedupeSummary("新建对话", "新建对话 · 周报")).toBe("周报");
    expect(dedupeSummary("Run command", "run command - npm test")).toBe("npm test");
  });

  it("整句等于标题时摘要为空；标题后不跟分隔符的不算复述", () => {
    expect(dedupeSummary("修改规则", "修改规则")).toBe("");
    expect(dedupeSummary("新建对话", "新建对话记录.md")).toBe("新建对话记录.md");
    expect(dedupeSummary("修改记忆", "项目约定")).toBe("项目约定");
    expect(dedupeSummary("", "项目约定")).toBe("项目约定");
    expect(dedupeSummary("修改记忆", "  ")).toBe("");
  });

  it("节点版：标题或摘要不是字符串时原样返回摘要", () => {
    expect(dedupeSummaryNode("修改记忆", "修改记忆：项目约定")).toBe("项目约定");
    const node = { type: "span" };
    expect(dedupeSummaryNode("修改记忆", node as never)).toBe(node);
  });
});
