import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { takeApprovalEdits } from "../../../features/chat/approval-edits/approvalEdits";
import { initI18n } from "../../../i18n";
import { useModelStore } from "../../../stores/modelStore";
import { ConversationCreateDetails } from "./ConversationCreateDetails";
import { ToolPermissionCard } from "./ToolPermissionCard";

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("conversation-create approval card", () => {
  it("shows the whole task on a conversation-create card", () => {
    const task = "把今天的会议纪要整理成待办：逐条列出负责人和截止时间，并回信给我";
    render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="conversation"
        toolInput={{
          action: "create",
          title: "整理会议纪要",
          message: task,
          action_name: "新建对话并转交任务",
        }}
        status="pending"
        kind="conversation_create"
        approvalScope="single_call"
        onApprove={vi.fn()}
      />,
    );

    expect(screen.getByText("新建对话确认")).toBeInTheDocument();
    // 对话标题只在卡头摘要出现一次，正文不再重复「标题：…」（12-01 摘要去重）。
    expect(screen.getAllByText("整理会议纪要")).toHaveLength(1);
    // 任务正文必须完整可读：审批时不能只剩 200 字的参数预览。
    expect(screen.getByText(task)).toBeInTheDocument();
    // 单次放行：既不能「本轮都允许」，也不能「本次始终允许」。
    expect(screen.queryByRole("button", { name: /本轮都允许/ })).not.toBeInTheDocument();
    // 没指定目标项目：卡片与以前一样，不写目标。
    expect(screen.queryByTestId("conversation-create-target")).not.toBeInTheDocument();
  });

  function renderTarget(target: Record<string, unknown>) {
    render(
      <ToolPermissionCard
        approvalId="a2"
        toolName="conversation"
        toolInput={{ action: "create", title: "整理", message: "做事", ...target }}
        status="pending"
        kind="conversation_create"
        approvalScope="single_call"
        onApprove={vi.fn()}
      />,
    );
    return screen.getByTestId("conversation-create-target");
  }

  it("names the target project and flags it when it differs from the source", () => {
    const line = renderTarget({
      workspace: "报表",
      target_workspace_name: "报表",
      target_is_global: false,
      source_workspace_name: "主项目",
      cross_project: true,
    });
    expect(line).toHaveTextContent("新对话位置: 报表 (不在当前项目「主项目」)");
    expect(line.className).toContain("text-warning");
  });

  it("writes 全局 for a global target", () => {
    const line = renderTarget({
      workspace: "@global",
      target_workspace_name: "",
      target_is_global: true,
      source_workspace_name: "主项目",
      cross_project: true,
    });
    expect(line).toHaveTextContent("新对话位置: 全局");
  });

  it("does not flag a target in the same project", () => {
    const line = renderTarget({
      workspace: "主项目",
      target_workspace_name: "主项目",
      target_is_global: false,
      source_workspace_name: "主项目",
      cross_project: false,
    });
    expect(line).toHaveTextContent("新对话位置: 主项目");
    expect(line).not.toHaveTextContent("不在当前项目");
    expect(line.className).not.toContain("text-warning");
  });
});

describe("conversation-create approval card: model", () => {
  const MODELS = [
    { key: "claude-alpha", label: "Alpha", displayName: "Alpha" },
    { key: "claude-beta", label: "Beta", displayName: "Beta" },
  ];

  beforeEach(() => {
    useModelStore.setState({ models: MODELS });
    takeApprovalEdits("m1");
  });

  function renderModel(model: Record<string, unknown>) {
    render(
      <ToolPermissionCard
        approvalId="m1"
        toolName="conversation"
        toolInput={{ action: "create", title: "整理", message: "做事", ...model }}
        status="pending"
        kind="conversation_create"
        approvalScope="single_call"
        onApprove={vi.fn()}
      />,
    );
    return screen.getByTestId("conversation-create-model");
  }

  function pick(displayName: string) {
    fireEvent.click(screen.getByTestId("model-cascader-trigger"));
    const panel = screen.getByTestId("model-cascader-panel");
    fireEvent.click(within(panel).getByTitle(displayName));
  }

  it("shows the chosen model and records an edit only when the user changes it", () => {
    const line = renderModel({ model_key: "claude-alpha", model_name: "Alpha" });
    expect(line).toHaveTextContent("Alpha");

    pick("Beta");
    expect(takeApprovalEdits("m1")).toEqual({ model: "claude-beta" });

    // 改回默认值就撤销：批准时不带 edits。
    pick("Beta");
    pick("Alpha");
    expect(takeApprovalEdits("m1")).toBeUndefined();
  });

  it("shows the plain name and a hint when the model is unverified", () => {
    const line = renderModel({
      model_key: "vendor-unlisted",
      model_name: "vendor-unlisted",
      model_unverified: true,
    });
    expect(line).toHaveTextContent("vendor-unlisted");
    expect(screen.getByText(/暂时无法校验模型/)).toBeInTheDocument();
  });

  it("locks the picker once the card is no longer pending", () => {
    render(
      <ConversationCreateDetails
        payload={{
          title: "整理",
          message: "做事",
          target: null,
          model: { key: "claude-alpha", name: "Alpha", unverified: false },
          approvalId: "m1",
          pending: false,
        }}
      />,
    );
    expect(screen.getByTestId("model-cascader-trigger")).toBeDisabled();
  });

  it("records no effort edit for models without an effort menu", () => {
    renderModel({ model_key: "claude-alpha", model_name: "Alpha" });
    expect(takeApprovalEdits("m1")).toBeUndefined();
  });

  it("omits the model line when sidecar sent no model", () => {
    expect(() => renderModel({})).toThrow();
    expect(screen.queryByTestId("model-cascader-trigger")).not.toBeInTheDocument();
  });
});

describe("conversation-create approval card: reasoning effort", () => {
  const efforts = (defaultId: string) =>
    ["low", "medium", "high"].map((id) => ({
      id,
      display_name: { low: "低", medium: "中", high: "高" }[id]!,
      is_default: id === defaultId,
    }));
  const MODELS = [
    {
      key: "claude-alpha",
      label: "Alpha",
      displayName: "Alpha",
      thinkingEfforts: efforts("medium"),
    },
    { key: "claude-beta", label: "Beta", displayName: "Beta", thinkingEfforts: efforts("low") },
  ];

  beforeEach(() => {
    // 全局只记了 Beta 的档位：Alpha 回落服务端默认档「中」。
    useModelStore.setState({ models: MODELS, effortByModel: { "claude-beta": "high" } });
    takeApprovalEdits("e1");
  });

  function renderCard() {
    render(
      <ToolPermissionCard
        approvalId="e1"
        toolName="conversation"
        toolInput={{ action: "create", title: "整理", message: "做事", model_key: "claude-alpha" }}
        status="pending"
        kind="conversation_create"
        approvalScope="single_call"
        onApprove={vi.fn()}
      />,
    );
    return screen.getByTestId("model-cascader-trigger");
  }

  function pickEffort(label: string) {
    fireEvent.click(screen.getByTestId("model-cascader-trigger"));
    fireEvent.click(within(screen.getByTestId("model-cascader-panel")).getByText(label));
  }

  function pickModel(displayName: string) {
    fireEvent.click(screen.getByTestId("model-cascader-trigger"));
    fireEvent.click(within(screen.getByTestId("model-cascader-panel")).getByTitle(displayName));
  }

  it("shows the default effort and carries it on the card", () => {
    expect(renderCard()).toHaveTextContent("Alpha · 中");
    expect(takeApprovalEdits("e1")).toEqual({ reasoning_effort: "medium" });
  });

  it("updates the shown effort right away and records it, without touching the global memory", () => {
    const trigger = renderCard();
    pickEffort("高");
    expect(trigger).toHaveTextContent("Alpha · 高");
    expect(takeApprovalEdits("e1")).toEqual({ reasoning_effort: "high" });
    expect(useModelStore.getState().effortByModel).toEqual({ "claude-beta": "high" });
  });

  it("falls back to the new model's remembered effort when the model changes", () => {
    const trigger = renderCard();
    pickEffort("低");
    pickModel("Beta");
    expect(trigger).toHaveTextContent("Beta · 高");
    expect(takeApprovalEdits("e1")).toEqual({ model: "claude-beta", reasoning_effort: "high" });

    pickModel("Alpha");
    expect(trigger).toHaveTextContent("Alpha · 中");
    expect(takeApprovalEdits("e1")).toEqual({ reasoning_effort: "medium" });
  });
});
