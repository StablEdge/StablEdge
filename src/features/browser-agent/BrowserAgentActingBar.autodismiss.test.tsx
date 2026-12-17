import { act, render } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { useBrowserAgentActingStore } from "../../stores/browserAgentActingStore";
import type { BrowserAgentActing } from "../../stores/browserAgentActingStore";
import { BrowserAgentActingBar } from "./BrowserAgentActingBar";
import { ACTING_DONE_AUTO_DISMISS_MS } from "./useActingDoneAutoDismiss";

const TAB = "tab-1";

function setActing(patch: Partial<BrowserAgentActing>) {
  useBrowserAgentActingStore.setState((s) => ({
    byTab: {
      ...s.byTab,
      [TAB]: { threadId: "thread-1", step: null, active: true, endedReason: null, ...patch },
    },
  }));
}

let dismiss: ReturnType<typeof vi.fn<(tabId: string) => void>>;

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  vi.useFakeTimers();
  dismiss = vi.fn<(tabId: string) => void>();
  useBrowserAgentActingStore.setState({ byTab: {}, dismiss });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("BrowserAgentActingBar · 已完成自动收起", () => {
  it("done：满 4 秒才 dismiss(tabId)", () => {
    expect(ACTING_DONE_AUTO_DISMISS_MS).toBe(4000);
    setActing({ active: false, endedReason: "done" });
    render(<BrowserAgentActingBar tabId={TAB} />);
    act(() => vi.advanceTimersByTime(ACTING_DONE_AUTO_DISMISS_MS - 1));
    expect(dismiss).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledWith(TAB);
  });

  it.each(["error", "stopped"] as const)("%s：10 秒后也不自动 dismiss", (reason) => {
    setActing({ active: false, endedReason: reason });
    render(<BrowserAgentActingBar tabId={TAB} />);
    act(() => vi.advanceTimersByTime(10_000));
    expect(dismiss).not.toHaveBeenCalled();
  });

  it.each([null, "click"])("active（step=%s）：10 秒内一直显示，不 dismiss", (step) => {
    setActing({ active: true, endedReason: null, step });
    const { getByTestId } = render(<BrowserAgentActingBar tabId={TAB} />);
    act(() => vi.advanceTimersByTime(10_000));
    expect(getByTestId("browser-agent-acting-bar")).toBeInTheDocument();
    expect(dismiss).not.toHaveBeenCalled();
  });

  it("4 秒内重新 active：不会 dismiss", () => {
    setActing({ active: false, endedReason: "done" });
    render(<BrowserAgentActingBar tabId={TAB} />);
    act(() => vi.advanceTimersByTime(2000));
    act(() => setActing({ active: true, endedReason: null, step: "click" }));
    act(() => vi.advanceTimersByTime(10_000));
    expect(dismiss).not.toHaveBeenCalled();
  });

  it("卸载后：不会 dismiss", () => {
    setActing({ active: false, endedReason: "done" });
    const { unmount } = render(<BrowserAgentActingBar tabId={TAB} />);
    act(() => vi.advanceTimersByTime(1000));
    unmount();
    act(() => vi.advanceTimersByTime(10_000));
    expect(dismiss).not.toHaveBeenCalled();
  });
});
