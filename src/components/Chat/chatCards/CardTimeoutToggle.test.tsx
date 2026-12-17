import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { useCardTimeoutStore } from "../../../stores/cardTimeoutStore";
import { AskQuestionCard } from "./AskQuestionCard";
import { ToolPermissionCard } from "./ToolPermissionCard";

const sidecarFetch = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/sidecar", () => ({ sidecarFetch }));

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useCardTimeoutStore.setState({ untimed: [], loaded: true, saving: false });
  sidecarFetch.mockImplementation((_path: string, init?: RequestInit) =>
    Promise.resolve(init?.body ? JSON.parse(String(init.body)) : { untimed_card_categories: [] }),
  );
});

afterEach(() => {
  sidecarFetch.mockReset();
});

/** 审批卡的倒计时在卡头短标上，完整的话写在它的 aria-description 里。 */
function approvalDeadline() {
  return screen.queryByTestId("decision-deadline");
}

function renderShellCard() {
  return render(
    <ToolPermissionCard
      approvalId="a1"
      toolName="shell_execute"
      toolInput={{ command: "ls" }}
      status="pending"
      timeoutSeconds={120}
      timeoutCategory="shell"
      onApprove={vi.fn()}
    />,
  );
}

describe("卡片底部的此类不限时开关", () => {
  it("打开后隐藏倒计时并把类别写回 sidecar", async () => {
    const user = userEvent.setup();
    renderShellCard();
    expect(approvalDeadline()).toHaveAttribute(
      "aria-description",
      expect.stringContaining("120 秒内未确认"),
    );

    const toggle = screen.getByTestId("card-timeout-toggle");
    expect(toggle).toHaveAttribute("aria-checked", "false");
    await user.click(toggle);

    expect(sidecarFetch).toHaveBeenCalledWith(
      "/api/v1/settings/general",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ untimed_card_categories: ["shell"] }),
      }),
    );
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(approvalDeadline()).not.toBeInTheDocument();
  });

  it("设置页改成不限时后，已在倒计时的卡片也停表", () => {
    renderShellCard();
    expect(approvalDeadline()).toHaveAttribute(
      "aria-description",
      expect.stringContaining("120 秒内未确认"),
    );
    act(() => useCardTimeoutStore.setState({ untimed: ["shell"] }));
    expect(approvalDeadline()).not.toBeInTheDocument();
  });

  it("保存失败时回滚开关状态", async () => {
    const user = userEvent.setup();
    sidecarFetch.mockRejectedValueOnce(new Error("boom"));
    renderShellCard();
    const toggle = screen.getByTestId("card-timeout-toggle");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle).toHaveAttribute("aria-description", expect.stringContaining("保存失败"));
  });

  it("过期的审批卡和询问卡也能直接设成不限时", async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="shell_execute"
        toolInput={{ command: "ls" }}
        status="expired"
        timeoutCategory="shell"
        onApprove={vi.fn()}
      />,
    );
    const toggle = screen.getByTestId("card-timeout-toggle");
    expect(toggle).toHaveAttribute("aria-description", expect.stringContaining("不会再自动过期"));
    await user.click(toggle);
    expect(useCardTimeoutStore.getState().untimed).toEqual(["shell"]);
    unmount();

    render(
      <AskQuestionCard
        questionId="q1"
        question="要哪种？"
        options={[{ label: "A" }]}
        answerExpired
        timeoutCategory="ask_user"
        onSubmit={vi.fn()}
      />,
    );
    await user.click(screen.getByTestId("card-timeout-toggle"));
    expect(useCardTimeoutStore.getState().untimed).toEqual(["shell", "ask_user"]);
  });

  it("事件不带类别时按卡片内容推断，开关照常出现", async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="shell_execute"
        toolInput={{ command: "ls" }}
        status="pending"
        onApprove={vi.fn()}
      />,
    );
    await user.click(screen.getByTestId("card-timeout-toggle"));
    expect(useCardTimeoutStore.getState().untimed).toEqual(["shell"]);
    unmount();

    render(
      <AskQuestionCard
        questionId="q1"
        questions={[
          {
            id: "q1",
            question: "填入密钥",
            options: [],
            allowMultiple: false,
            inputKind: "secret_env",
            names: ["API_KEY"],
          },
        ]}
        onSubmit={vi.fn()}
      />,
    );
    await user.click(screen.getByTestId("card-timeout-toggle"));
    expect(useCardTimeoutStore.getState().untimed).toEqual(["shell", "ask_user"]);
  });

  it("弱化小开关只写「不自动过期」，所管类别写在 title 里，不会被当成全局开关（12-01）", async () => {
    const user = userEvent.setup();
    render(
      <AskQuestionCard
        questionId="q1"
        question="要哪种？"
        options={[{ label: "A" }]}
        timeoutCategory="ask_user"
        onSubmit={vi.fn()}
      />,
    );
    const toggle = screen.getByTestId("card-timeout-toggle");
    expect(toggle).toHaveTextContent(/^不自动过期$/);
    expect(toggle).toHaveAttribute("title", "询问卡片 · 不自动过期");
    // 不铺底、不描边，不抢主按钮。
    expect(toggle.className).not.toMatch(/\bbg-/);
    expect(toggle.className).not.toMatch(/\bborder\b/);
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(toggle).toHaveTextContent(/^不自动过期$/);
  });

  it("悬浮提示说明不自动过期不等于免确认，开关前后都在", async () => {
    const user = userEvent.setup();
    renderShellCard();
    const toggle = screen.getByTestId("card-timeout-toggle");
    expect(toggle).toHaveAttribute("aria-description", expect.stringContaining("卡片仍需你确认"));
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-description", expect.stringContaining("不自动过期"));
    expect(toggle).toHaveAttribute("aria-description", expect.stringContaining("卡片仍需你确认"));
  });

  it("设置尚未读到时先拉取再保存，不会清掉其他已开类别", async () => {
    const user = userEvent.setup();
    useCardTimeoutStore.setState({ untimed: [], loaded: false });
    sidecarFetch.mockImplementation((_path: string, init?: RequestInit) =>
      Promise.resolve(
        init?.body ? JSON.parse(String(init.body)) : { untimed_card_categories: ["browser"] },
      ),
    );
    renderShellCard();
    await user.click(screen.getByTestId("card-timeout-toggle"));
    expect(sidecarFetch).toHaveBeenCalledWith(
      "/api/v1/settings/general",
      expect.objectContaining({
        method: "PUT",
        // 服务端按固定类别顺序规范化，与点击先后无关。
        body: JSON.stringify({ untimed_card_categories: ["shell", "browser"] }),
      }),
    );
  });

  it("读不到设置时拒绝整表覆盖", async () => {
    const user = userEvent.setup();
    useCardTimeoutStore.setState({ untimed: [], loaded: false });
    sidecarFetch.mockRejectedValue(new Error("offline"));
    renderShellCard();
    const toggle = screen.getByTestId("card-timeout-toggle");
    await user.click(toggle);
    expect(sidecarFetch).not.toHaveBeenCalledWith(
      "/api/v1/settings/general",
      expect.objectContaining({ method: "PUT" }),
    );
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle).toHaveAttribute("aria-description", expect.stringContaining("保存失败"));
  });

  it("询问卡显示倒计时，不限时类别下隐藏", () => {
    const props = {
      questionId: "q1",
      question: "要哪种？",
      options: [{ label: "A" }],
      timeoutSeconds: 300,
      timeoutCategory: "ask_user",
      onSubmit: vi.fn(),
    };
    const { rerender } = render(<AskQuestionCard {...props} />);
    // 统一卡片 Q4：倒计时是卡头短标「300 秒」，完整的话在悬停浮层和 aria-description 里。
    const chip = screen.getByTestId("decision-deadline");
    expect(chip).toHaveTextContent("300 秒");
    expect(chip).toHaveAttribute("aria-description", expect.stringContaining("300 秒内未回答"));
    expect(screen.getByTestId("card-timeout-toggle")).toBeInTheDocument();

    act(() => useCardTimeoutStore.setState({ untimed: ["ask_user"] }));
    rerender(<AskQuestionCard {...props} />);
    expect(screen.queryByTestId("decision-deadline")).not.toBeInTheDocument();
  });
});
