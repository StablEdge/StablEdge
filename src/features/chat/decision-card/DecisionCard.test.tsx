import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Terminal } from "../../../shared/ui/icons";
import { initI18n } from "../../../i18n";
import { EVENT } from "../../../platform/events";
import { useCardTimeoutStore } from "../../../stores/cardTimeoutStore";
import { DecisionCard } from "./DecisionCard";
import { DecisionOutcomeRow } from "./DecisionCardParts";

const sidecarFetch = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/sidecar", () => ({ sidecarFetch }));
const emitUiEventMock = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => {}));
vi.mock("../../../platform/emit", () => ({ emitUiEvent: emitUiEventMock }));

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useCardTimeoutStore.setState({ untimed: [], loaded: true, saving: false });
});

afterEach(() => {
  sidecarFetch.mockReset();
  emitUiEventMock.mockClear();
});

function renderWaiting(deadline: { remaining: number; fullText: string } | null = null) {
  return render(
    <DecisionCard
      icon={<Terminal size={14} />}
      title="执行命令"
      summary="npm run build"
      status="waiting"
      deadline={deadline}
      timeoutCategory="shell"
      actions={<button type="button">允许</button>}
    >
      <pre>npm run build</pre>
    </DecisionCard>,
  );
}

describe("DecisionCard 外壳", () => {
  it("卡头：标题、摘要；等待中不挂「待确认」（12-01）；正文和按钮照传入的摆", () => {
    renderWaiting();
    const header = screen.getByTestId("decision-card-header");
    expect(header).toHaveTextContent("执行命令");
    expect(header).toHaveTextContent("npm run build");
    expect(header).not.toHaveTextContent("待确认");
    expect(header.querySelector("[data-status-tone]")).toBeNull();
    expect(screen.getByTestId("decision-card")).toHaveAttribute("data-decision-status", "waiting");
    expect(screen.getByRole("button", { name: "允许" })).toBeInTheDocument();
  });

  it("结束后卡头照旧挂状态词；摘要开头复述标题时去掉", () => {
    render(
      <DecisionCard icon={null} title="修改记忆" summary="修改记忆：项目约定" status="approved" />,
    );
    const header = screen.getByTestId("decision-card-header");
    expect(header).toHaveTextContent("已允许");
    expect(header).toHaveTextContent("项目约定");
    expect(header).not.toHaveTextContent("修改记忆：");
  });

  it("等待中带「不自动过期」开关；结束后不再出开关", () => {
    const { unmount } = renderWaiting();
    expect(screen.getByTestId("card-timeout-toggle")).toBeInTheDocument();
    unmount();
    render(<DecisionCard icon={null} title="执行命令" status="approved" timeoutCategory="shell" />);
    expect(screen.queryByTestId("card-timeout-toggle")).toBeNull();
    expect(screen.queryByTestId("decision-card-footer")).toBeNull();
  });

  it("倒计时在卡头右侧显示短标，完整的话放在悬停说明里", () => {
    renderWaiting({ remaining: 58, fullText: "58 秒内未确认将自动取消本次工具调用" });
    const chip = screen.getByTestId("decision-deadline");
    expect(chip).toHaveTextContent("58 秒");
    expect(chip).not.toHaveTextContent("自动取消");
    expect(chip).toHaveAttribute("aria-description", "58 秒内未确认将自动取消本次工具调用");
  });

  it("倒计时浮层里的链接直达卡片等待时限的设置页", async () => {
    const user = userEvent.setup();
    renderWaiting({ remaining: 58, fullText: "58 秒内未确认将自动取消本次工具调用" });
    await user.hover(screen.getByTestId("decision-deadline"));
    await user.click(await screen.findByTestId("card-timeout-settings-link"));
    expect(emitUiEventMock).toHaveBeenCalledWith(EVENT.UI.OPEN_SETTINGS, { tab: "agent.safety" });
  });
});

describe("DecisionOutcomeRow 结局行", () => {
  it("一行显示结局，点开看当时的内容", async () => {
    const user = userEvent.setup();
    render(
      <DecisionOutcomeRow status="approved" title="执行命令" summary="npm run build">
        <pre>npm run build</pre>
      </DecisionOutcomeRow>,
    );
    const row = screen.getByRole("button", { expanded: false });
    expect(row).toHaveTextContent("已允许");
    expect(screen.queryByTestId("decision-outcome-detail")).toBeNull();
    await user.click(row);
    expect(screen.getByTestId("decision-outcome-detail")).toBeInTheDocument();
  });

  it("defaultOpen 一开始就展开，结局行自带雾块底", () => {
    render(
      <DecisionOutcomeRow status="approved" title="安装 MCP 服务器" defaultOpen>
        <p>下一步</p>
      </DecisionOutcomeRow>,
    );
    expect(screen.getByRole("button", { expanded: true })).toBeInTheDocument();
    expect(screen.getByTestId("decision-outcome-detail")).toHaveTextContent("下一步");
    expect(screen.getByTestId("decision-outcome")).toHaveClass(
      "rounded-chat-block",
      "bg-chat-block",
    );
  });

  it("受控：展开由调用方决定，点击只回调", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const { rerender } = render(
      <DecisionOutcomeRow status="approved" title="执行命令" open onOpenChange={onOpenChange}>
        <pre>npm run build</pre>
      </DecisionOutcomeRow>,
    );
    await user.click(screen.getByRole("button", { expanded: true }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.getByTestId("decision-outcome-detail")).toBeInTheDocument();
    rerender(
      <DecisionOutcomeRow
        status="approved"
        title="执行命令"
        open={false}
        onOpenChange={onOpenChange}
      >
        <pre>npm run build</pre>
      </DecisionOutcomeRow>,
    );
    expect(screen.queryByTestId("decision-outcome-detail")).toBeNull();
  });

  it("没有原内容时不能展开", () => {
    render(<DecisionOutcomeRow status="rejected" title="执行命令" />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByTestId("decision-outcome")).toHaveTextContent("已拒绝");
  });

  it("className 拼在雾块底后面，和外壳一致", () => {
    render(<DecisionOutcomeRow status="resumed" title="插件续跑" className="mt-1.5" />);
    expect(screen.getByTestId("decision-outcome")).toHaveClass("bg-chat-block", "mt-1.5");
  });
});
