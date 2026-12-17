import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UsageRing } from "./UsageRing";
import {
  useBackgroundCompactStore,
  type PendingCompaction,
} from "../../features/background-compact/backgroundCompactStore";

const usage = {
  currentSegmentId: "segment-lite",
  modeSignature: "agent:lite",
  currentSegment: {
    contextTokens: 800,
    contextWindow: 200000,
    modelKey: "lite-model",
    cumulativeTokens: 800,
    roleUsage: {
      "agent/executor": {
        contextTokens: 800,
        cumulativeTokens: 800,
        modelKey: "lite-model",
      },
    },
  },
  lifetime: {
    contextTokens: 800,
    contextWindow: 200000,
    modelKey: "lite-model",
    cumulativeTokens: 10800,
    roleUsage: {
      "agent/executor": {
        contextTokens: 800,
        cumulativeTokens: 800,
        modelKey: "lite-model",
      },
      harness_review: {
        contextTokens: 1000,
        cumulativeTokens: 10000,
        modelKey: "reviewer",
      },
    },
  },
};

vi.mock("antd", () => ({
  Popover: ({ content, children }: { content: React.ReactNode; children: React.ReactNode }) => (
    <div>
      <div data-testid="popover">{content}</div>
      {children}
    </div>
  ),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => {
      if (key === "usage.ratioPlain") return `${values?.used} / ${values?.total}`;
      if (key === "usage.ariaPercent") return `Context usage ${values?.percent}%`;
      if (key === "usage.thresholds") return `soft ${values?.soft}% hard ${values?.hard}%`;
      return key;
    },
  }),
}));

const chatState = vi.hoisted(() => ({
  contextUsageByThread: {} as Record<string, unknown>,
  streamingByThread: {} as Record<string, unknown>,
  segmentsByThread: {} as Record<string, unknown[]>,
  hydratedRevisionByThread: {} as Record<string, number>,
  renderPagesByThread: {} as Record<string, unknown>,
}));

vi.mock("../../stores/chatStore", () => ({
  useChatStore: (selector: (state: unknown) => unknown) => selector(chatState),
}));

const getRingContextWindowMock = vi.hoisted(() => vi.fn(() => 200000));

vi.mock("../../stores/modelStore", () => ({
  useModelStore: (selector: (state: unknown) => unknown) =>
    selector({ models: [], selectedModelKey: "", modelByThread: {} }),
  getRingContextWindow: getRingContextWindowMock,
  resolveThreadModelKey: () => "",
}));

const compactMock = vi.hoisted(() => vi.fn());
vi.mock("../../features/chat/usage/compactContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/chat/usage/compactContext")>()),
  compactThreadContext: compactMock,
}));

const userTurn = { id: "u1", role: "user", segType: "user", seqNo: 1, content: "hi" };

function panel(): HTMLElement {
  return screen.getByTestId("context-usage-panel");
}

describe("UsageRing", () => {
  beforeEach(() => {
    compactMock.mockReset();
    chatState.contextUsageByThread = { "thread-1": usage };
    chatState.streamingByThread = {};
    chatState.segmentsByThread = { "thread-1": [userTurn] };
    chatState.hydratedRevisionByThread = { "thread-1": 1 };
    chatState.renderPagesByThread = {};
    useBackgroundCompactStore.setState({ byThread: {} });
  });

  it("Lite 默认只显示当前分段，全生命周期明细收在折叠区里", () => {
    render(<UsageRing threadId="thread-1" />);
    const details = panel().querySelector("details") as HTMLElement;
    expect(details).not.toBeNull();
    expect(within(details).getByText("10,800 usage.tokens")).toBeInTheDocument();
    expect(within(details).getByText("harness_review")).toBeInTheDocument();
    expect(within(details).getByTitle("agent/executor")).toBeInTheDocument();

    const defaultView = panel().cloneNode(true) as HTMLElement;
    defaultView.querySelector("details")?.remove();
    expect(defaultView.textContent).toContain("800 usage.tokens");
    expect(defaultView.textContent).not.toContain("harness_review");
    expect(defaultView.querySelector('[title="agent/executor"]')).toBeNull();
  });

  it("环与面板进度条按 Lite 的两条压缩线画刻度，12 点为起点顺时针", () => {
    const { container } = render(<UsageRing threadId="thread-1" />);
    const ticks = Array.from(container.querySelectorAll('[data-testid="usage-ring-tick"]'));
    expect(
      ticks.map((tick) => [tick.getAttribute("data-kind"), tick.getAttribute("data-ratio")]),
    ).toEqual([
      ["soft", "0.7"],
      ["hard", "0.85"],
    ]);
    // 比例 0.7 在 SVG 自身（旋转前）坐标里是 252°：外端在圆心左上，与进度圈同一起点、同一方向。
    const soft = ticks[0];
    const center = 9;
    expect(Number(soft.getAttribute("x2"))).toBeLessThan(center);
    expect(Number(soft.getAttribute("y2"))).toBeLessThan(center);
    const bar = screen.getAllByTestId("usage-bar-tick").map((tick) => tick.style.left);
    expect(bar).toEqual(["70%", "85%"]);
    expect(screen.getByTestId("usage-thresholds").textContent).toBe("soft 70% hard 85%");
  });

  it("Complex 主对话的刻度换成 60% / 75%", () => {
    chatState.contextUsageByThread = { "thread-1": { ...usage, modeSignature: "agent:complex" } };
    render(<UsageRing threadId="thread-1" />);
    expect(screen.getAllByTestId("usage-bar-tick").map((tick) => tick.style.left)).toEqual([
      "60%",
      "75%",
    ]);
    expect(screen.getAllByTestId("usage-ring-tick")).toHaveLength(2);
  });

  it("选中别的模型不改变分母，仍按实际在用模型的窗口", () => {
    getRingContextWindowMock.mockReturnValueOnce(8000);
    render(<UsageRing threadId="thread-1" />);
    expect(panel().textContent).toContain("800 / 200,000");
  });

  it("点压缩按钮发起本对话的主动压缩", () => {
    render(<UsageRing threadId="thread-1" />);
    fireEvent.click(within(panel()).getByRole("button", { name: /usage.compact/ }));
    expect(compactMock).toHaveBeenCalledWith("thread-1");
  });

  it("回复进行中或上次压缩后没有新对话时，压缩按钮不可用", () => {
    chatState.streamingByThread = { "thread-1": { turnId: "a" } };
    const { unmount } = render(<UsageRing threadId="thread-1" />);
    expect(within(panel()).getByRole("button", { name: /usage.compact/ })).toBeDisabled();
    expect(panel().textContent).toContain("usage.compactStreaming");
    unmount();

    chatState.streamingByThread = {};
    chatState.segmentsByThread = {
      "thread-1": [userTurn, { id: "s1", role: "assistant", segType: "summary", seqNo: 3 }],
    };
    render(<UsageRing threadId="thread-1" />);
    expect(within(panel()).getByRole("button", { name: /usage.compact/ })).toBeDisabled();
    expect(panel().textContent).toContain("usage.compactNothing");
  });

  it("后台压缩在途或待送达时，压缩按钮不可用并说明完成后自动生效", () => {
    useBackgroundCompactStore.setState({
      byThread: { "thread-1": { compactionId: "c1" } as unknown as PendingCompaction },
    });
    render(<UsageRing threadId="thread-1" />);
    const button = within(panel()).getByRole("button", { name: /usage.compact/ });
    expect(button).toBeDisabled();
    expect(panel().textContent).toContain("usage.compactBackground");
    fireEvent.click(button);
    expect(compactMock).not.toHaveBeenCalled();
  });

  it("只分页加载了尾部的长对话仍可压缩", () => {
    chatState.segmentsByThread = {};
    chatState.hydratedRevisionByThread = {};
    chatState.renderPagesByThread = {
      "thread-1": { segments: [{ ...userTurn, seqNo: 200 }], hasMoreBefore: true },
    };
    render(<UsageRing threadId="thread-1" />);
    expect(within(panel()).getByRole("button", { name: /usage.compact/ })).toBeEnabled();
  });
});
