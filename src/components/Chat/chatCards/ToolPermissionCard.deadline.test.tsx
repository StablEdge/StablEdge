/**
 * 确认卡按「段的 createdAt + timeoutSeconds」判过期：重启后打开一张 6 小时前创建、仍标着 pending 的卡，
 * 挂载即显示过期、按钮不可点并把段落成 expired；侧栏 / 标签角标与提醒条同一份段数据都不再计入。
 */
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import type { ChatSegment } from "../../../entities/chat/types";
import { useCardTimeoutStore } from "../../../stores/cardTimeoutStore";
import { useChatStore } from "../../../stores/chatStore";
import { createSegment } from "../../../stores/renderTurns";
import { toolPermissionPart } from "../../../stores/renderTurnsMetaParts";
import { pendingInterventionOf } from "../../../features/chat/intervention/pendingIntervention";
import { threadSegmentDecisions } from "../../../features/chat/decision-card/pendingDecisionModel";
import { ToolPermissionCard } from "./ToolPermissionCard";

const sidecarFetch = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/sidecar", () => ({ sidecarFetch }));

const SIX_HOURS_MS = 6 * 3600 * 1000;
const TIMEOUT_SECONDS = 360;
const expireApproval = vi.fn(async () => undefined);
const initialExpire = useChatStore.getState().expireApproval;

function staleSegment(): ChatSegment {
  return createSegment("thread-1", "turn-1", 1, "assistant", "tool_permission", "", {
    createdAt: Date.now() - SIX_HOURS_MS,
    metadata: {
      approvalId: "a-stale",
      toolName: "shell_execute",
      toolInput: { action_name: "运行脚本", command: "python a.py" },
      status: "pending",
      timeoutSeconds: TIMEOUT_SECONDS,
      timeoutCategory: "shell",
    },
  });
}

/** 与对话页同一条路：段 → 渲染 part → 卡片 props。 */
function renderCard(segment: ChatSegment) {
  const part = toolPermissionPart(segment);
  if (part.type !== "tool_permission") throw new Error("not a permission part");
  const { type: _type, seqNo: _seqNo, ...props } = part;
  return render(<ToolPermissionCard {...props} onApprove={vi.fn()} />);
}

function countedAsPending(segment: ChatSegment): { sidebar: boolean; strip: number } {
  return {
    sidebar: pendingInterventionOf([segment]) !== null,
    strip: threadSegmentDecisions([segment], []).length,
  };
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  expireApproval.mockClear();
  useChatStore.setState({ expireApproval });
  useCardTimeoutStore.setState({
    untimed: [],
    confirmedUntimed: [],
    releasedAt: {},
    loaded: true,
    saving: false,
  });
});

afterEach(() => {
  useChatStore.setState({ expireApproval: initialExpire });
  sidecarFetch.mockReset();
});

describe("ToolPermissionCard 按创建时刻判过期", () => {
  it("重启后打开 6 小时前的 pending 卡：挂载即过期、按钮不可点、落库；侧栏与提醒条都不计入", () => {
    const segment = staleSegment();
    renderCard(segment);
    expect(screen.getByTestId("tool-permission-expired")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "允许本次" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "拒绝" })).not.toBeInTheDocument();
    expect(expireApproval).toHaveBeenCalledTimes(1);
    expect(expireApproval).toHaveBeenCalledWith("a-stale");
    expect(countedAsPending(segment)).toEqual({ sidebar: false, strip: 0 });
  });

  it("没读到 sidecar 设置时不判过期，侧栏照样计入；回包（全部限时）后立刻过期、不再计入", () => {
    useCardTimeoutStore.setState({ loaded: false });
    sidecarFetch.mockReturnValue(new Promise(() => undefined));
    const segment = staleSegment();
    renderCard(segment);
    expect(screen.queryByTestId("tool-permission-expired")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "允许本次" })).toBeInTheDocument();
    expect(expireApproval).not.toHaveBeenCalled();
    expect(countedAsPending(segment)).toEqual({ sidebar: true, strip: 1 });

    act(() => {
      useCardTimeoutStore.getState().syncFromSnapshot([]);
    });
    expect(screen.getByTestId("tool-permission-expired")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "允许本次" })).not.toBeInTheDocument();
    expect(expireApproval).toHaveBeenCalledWith("a-stale");
    expect(countedAsPending(segment)).toEqual({ sidebar: false, strip: 0 });
  });

  it("没到截止时间的 pending 卡照常可点，不触发过期", () => {
    const segment = { ...staleSegment(), createdAt: Date.now() };
    renderCard(segment);
    expect(screen.getByRole("button", { name: "允许本次" })).toBeInTheDocument();
    expect(expireApproval).not.toHaveBeenCalled();
    expect(countedAsPending(segment)).toEqual({ sidebar: true, strip: 1 });
  });
});
