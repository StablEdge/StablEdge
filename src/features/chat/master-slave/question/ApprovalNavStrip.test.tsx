import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { KnownThreadQuestion } from "./questionApi";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}|${JSON.stringify(params)}` : key,
  }),
}));
const revealMirror = vi.fn((_target: KnownThreadQuestion) => Promise.resolve(true));
vi.mock("./mirrorReveal", () => ({
  revealMirror: (target: KnownThreadQuestion) => revealMirror(target),
}));

const { ApprovalNavStrip } = await import("./ApprovalNavStrip");
const { makeMirror, makeQuestion } = await import("./questionTestFixtures");

const confirmA = makeMirror({ id: "a", created_at_ms: 30, source_excerpt: "运行单元测试" });
const confirmB = makeMirror({ id: "b", created_at_ms: 10, source_excerpt: "改 README" });
const credential = makeMirror({
  id: "c",
  created_at_ms: 20,
  source_kind: "agent_card",
  card_kind: "credential",
  title: "credential",
  source_excerpt: "github.com",
});
const others = [
  makeQuestion({ id: "q" }),
  makeMirror({ id: "login", card_kind: "login_state", source_kind: "agent_card" }),
  makeMirror({ id: "done", status: "delivered", answer_option: "approved" }),
];

const position = () => screen.getByTestId("approval-nav-position").textContent;
const revealedIds = () => revealMirror.mock.calls.map(([target]) => target.id);

describe("ApprovalNavStrip", () => {
  beforeEach(() => revealMirror.mockClear());

  it("没有待处理的确认卡和凭据卡时不出现", () => {
    render(<ApprovalNavStrip questions={others} />);
    expect(screen.queryByTestId("approval-nav")).toBeNull();
  });

  it("只列待处理的确认卡和凭据卡，按创建时间排序；没有批准或拒绝按钮", () => {
    render(<ApprovalNavStrip questions={[confirmA, ...others, confirmB, credential]} />);
    const strip = screen.getByTestId("approval-nav");
    expect(strip).toHaveTextContent('masterSlave.question.nav.title|{"count":3}');
    expect(position()).toBe('masterSlave.question.nav.position|{"index":1,"count":3}');
    expect(screen.getByTestId("approval-nav-current")).toHaveTextContent("改 README");
    const buttons = within(strip).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual([
      "masterSlave.question.nav.prev",
      "masterSlave.question.nav.next",
    ]);
  });

  it("上一条 / 下一条调用 mirrorReveal 定位", () => {
    render(<ApprovalNavStrip questions={[confirmA, confirmB, credential]} />);
    const next = screen.getByRole("button", { name: "masterSlave.question.nav.next" });
    const prev = screen.getByRole("button", { name: "masterSlave.question.nav.prev" });
    fireEvent.click(next);
    expect(revealedIds()).toEqual(["b"]);
    fireEvent.click(next);
    expect(revealedIds()).toEqual(["b", "c"]);
    expect(position()).toContain('"index":2');
    fireEvent.click(prev);
    expect(revealedIds()).toEqual(["b", "c", "b"]);
    fireEvent.click(prev);
    expect(revealedIds().at(-1)).toBe("a");
    expect(position()).toContain('"index":3');
  });

  it("当前卡结算后自动指向并定位下一张", () => {
    const { rerender } = render(<ApprovalNavStrip questions={[confirmA, confirmB, credential]} />);
    fireEvent.click(screen.getByRole("button", { name: "masterSlave.question.nav.next" }));
    expect(revealedIds()).toEqual(["b"]);
    rerender(
      <ApprovalNavStrip
        questions={[
          confirmA,
          { ...confirmB, status: "delivered", answer_option: "approved" },
          credential,
        ]}
      />,
    );
    expect(screen.getByTestId("approval-nav")).toHaveTextContent('"count":2');
    expect(screen.getByTestId("approval-nav-current")).toHaveTextContent("github.com");
    expect(revealedIds()).toEqual(["b", "c"]);
  });

  it("没点过导航时，结算不会自动跳转", () => {
    const { rerender } = render(<ApprovalNavStrip questions={[confirmA, confirmB]} />);
    rerender(<ApprovalNavStrip questions={[confirmA]} />);
    expect(revealMirror).not.toHaveBeenCalled();
  });
});
