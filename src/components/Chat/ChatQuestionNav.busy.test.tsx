// @vitest-environment jsdom
/**
 * 跳到未挂载问题时的加载层：等补页期间盖磨砂层、导航保持展开，跳转落定才撤；
 * 已挂载的跳转不盖层；被新跳转顶替时，旧的兑现不撤新层。
 */
import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  ITEM_TEST_ID,
  plainQ,
  renderNav,
  translate,
} from "../../features/chat/question-nav/__fixtures__/questionNavHarness";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: translate }),
}));
vi.mock("../../features/chat/question-nav/useNavThreadTitles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/chat/question-nav/useNavThreadTitles")>()),
  useNavThreadTitles: () => new Map<string, string>(),
}));
vi.mock("../../features/peer-inbox/peerMessages", () => ({ openPeerThread: vi.fn() }));
vi.mock("../../stores/subAgentTabActions", () => ({ openSubAgentTab: vi.fn() }));
vi.mock("./messageText", () => ({ copyText: vi.fn() }));

const BUSY_TEST_ID = "question-nav-busy";
const QUESTIONS = [plainQ(0), plainQ(1), plainQ(2)];

function deferred() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function clickRow(idx: number) {
  fireEvent.click(screen.getAllByTestId(ITEM_TEST_ID)[idx]);
}

describe("ChatQuestionNav 跳转加载层", () => {
  it("等补页期间显示加载层并保持展开，兑现后撤掉", async () => {
    const { nav, scrollToQuestion } = renderNav(QUESTIONS, 2);
    const jump = deferred();
    scrollToQuestion.mockReturnValueOnce(jump.promise);

    clickRow(0);

    expect(scrollToQuestion).toHaveBeenCalledWith(0);
    expect(screen.getByTestId(BUSY_TEST_ID)).toBeTruthy();
    expect(nav.classList.contains("is-busy")).toBe(true);
    expect(nav.getAttribute("aria-busy")).toBe("true");

    fireEvent.mouseLeave(nav);
    expect(screen.getByTestId(BUSY_TEST_ID)).toBeTruthy();

    await act(async () => {
      jump.resolve();
      await jump.promise;
    });
    expect(screen.queryByTestId(BUSY_TEST_ID)).toBeNull();
    expect(nav.classList.contains("is-busy")).toBe(false);
    expect(nav.hasAttribute("aria-busy")).toBe(false);
  });

  it("目标已挂载（不返回 Promise）时不显示加载层", () => {
    const { nav } = renderNav(QUESTIONS, 2);

    clickRow(1);

    expect(screen.queryByTestId(BUSY_TEST_ID)).toBeNull();
    expect(nav.classList.contains("is-busy")).toBe(false);
  });

  it("被新跳转顶替时，旧跳转兑现不撤新加载层", async () => {
    const { scrollToQuestion } = renderNav(QUESTIONS, 2);
    const first = deferred();
    const second = deferred();
    scrollToQuestion.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    clickRow(0);
    clickRow(1);
    await act(async () => {
      first.resolve();
      await first.promise;
    });
    expect(screen.getByTestId(BUSY_TEST_ID)).toBeTruthy();

    await act(async () => {
      second.resolve();
      await second.promise;
    });
    expect(screen.queryByTestId(BUSY_TEST_ID)).toBeNull();
  });
});
