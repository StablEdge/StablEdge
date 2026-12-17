import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../components/Chat/chatCards/FileToolCallCard", () => ({
  FileToolCallCard: () => <div data-testid="file-tool-call-card" />,
}));

vi.mock("react-i18next", async () => {
  const common = (await import("../../../i18n/locales/zh-CN/common.json")).default;
  const chat = (await import("../../../i18n/locales/zh-CN/chat.json")).default;
  const labels: Record<string, string> = { ...common, ...chat };
  const t = (key: string, options?: Record<string, unknown>) =>
    (labels[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name]));
  return { useTranslation: () => ({ t }) };
});

import { ToolCallBlock } from "../../../components/Chat/chatCards/ToolCallBlock";

function entry(scope: string, kind: string) {
  return JSON.stringify({ id: "mem-1", scope, kind, title: "合并规则", text: "正文" });
}

function renderCall(toolName: string, input: object | string, output?: string) {
  const raw = typeof input === "string" ? input : JSON.stringify(input);
  render(<ToolCallBlock calls={[{ toolCallId: "c1", toolName, input: raw, output }]} />);
}

describe("记忆写入卡显示档位", () => {
  it.each([
    ["project", "deep", "项目 · 深刻记忆"],
    ["project", "experience", "项目 · 经验记忆"],
    ["user", "deep", "全局 · 深刻记忆"],
    ["user", "experience", "全局 · 经验记忆"],
  ])("保存到 %s / %s", (scope, kind, label) => {
    const input = { action: "append", scope, kind, title: "合并规则", text: "正文" };
    renderCall("memory", input, `Memory saved to ${scope} scope. ${entry(scope, kind)}`);
    expect(screen.getByText("已保存")).toBeInTheDocument();
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.getByText("「合并规则」")).toBeInTheDocument();
    expect(screen.queryByText("保存记忆")).not.toBeInTheDocument();
  });

  it("更新与删除用宿主回填的档位", () => {
    renderCall(
      "memory",
      { action: "update", memory_id: "mem-1", text: "x" },
      entry("user", "deep"),
    );
    expect(screen.getByText("已更新")).toBeInTheDocument();
    expect(screen.getByText("全局 · 深刻记忆")).toBeInTheDocument();
  });

  it("删除回执带档位", () => {
    const output = `Memory forgotten. ${entry("project", "experience")}`;
    renderCall("memory", { action: "forget", memory_id: "mem-1", expected_revision: 1 }, output);
    expect(screen.getByText("已删除")).toBeInTheDocument();
    expect(screen.getByText("项目 · 经验记忆")).toBeInTheDocument();
  });

  it("旧消息没有档位信息时退回通用标题，不报错", () => {
    renderCall("memory", { action: "forget", memory_id: "mem-1" }, "Memory forgotten.");
    expect(screen.getByText("删除记忆")).toBeInTheDocument();
    expect(screen.queryByText("已删除")).not.toBeInTheDocument();
  });

  it("失败时不显示「已保存」", () => {
    const input = { action: "append", scope: "user", kind: "deep", text: "x" };
    renderCall("memory", input, "Error running memory: MEMORY_DEEP_TOO_LONG");
    expect(screen.queryByText("已保存")).not.toBeInTheDocument();
    expect(screen.getByText("全局 · 深刻记忆")).toBeInTheDocument();
  });
});

describe("记忆读取行显示档位", () => {
  it("带 scope / kind 的搜索显示档位与检索词", () => {
    renderCall("memory", { action: "search", scope: "project", kind: "deep", query: "合并" }, "[]");
    expect(screen.getByText("项目 · 深刻记忆")).toBeInTheDocument();
    expect(screen.getByText("合并")).toBeInTheDocument();
  });

  it("查看单条用结果里的档位", () => {
    renderCall("memory", { action: "get", memory_id: "mem-1" }, entry("user", "experience"));
    expect(screen.getByText("全局 · 经验记忆")).toBeInTheDocument();
  });
});
