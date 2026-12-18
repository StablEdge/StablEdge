import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AnchorNavigationBar } from "./AnchorNavigationBar";
import type { AnchorNavigation } from "./useAnchorWindow";

vi.mock("react-i18next", () => ({
  useTranslation: (ns: string) => ({ t: (key: string) => `${ns}:${key}` }),
}));

function fixture(): AnchorNavigation {
  return {
    detached: true,
    before: true,
    after: true,
    loading: false,
    rows: [],
    focus: undefined,
    notice: undefined,
    load: vi.fn(async () => undefined),
  };
}

describe("历史邻域导航", () => {
  it("只在点击时读取，方向分开；在途禁用两个按钮", () => {
    const anchor = fixture();
    const onNavigate = vi.fn();
    const { rerender } = render(<AnchorNavigationBar anchor={anchor} onNavigate={onNavigate} />);
    expect(anchor.load).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("chat:message.loadEarlier"));
    fireEvent.click(screen.getByText("workspace:search.loadMore"));
    expect(anchor.load).toHaveBeenNthCalledWith(1, "before");
    expect(anchor.load).toHaveBeenNthCalledWith(2, "after");
    rerender(<AnchorNavigationBar anchor={{ ...anchor, loading: true }} onNavigate={onNavigate} />);
    fireEvent.click(screen.getByText("workspace:search.loadMore"));
    expect(onNavigate).toHaveBeenCalledTimes(2);
  });

  it("失效用消息与状态文案，读取失败另报错误", () => {
    const anchor = { ...fixture(), before: false, after: false };
    const { rerender } = render(
      <AnchorNavigationBar anchor={{ ...anchor, notice: "gone" }} onNavigate={vi.fn()} />,
    );
    expect(screen.getByRole("status").textContent).toBe(
      "announcements:messages.button.text · chat:tool.status.expired",
    );
    rerender(<AnchorNavigationBar anchor={{ ...anchor, notice: "error" }} onNavigate={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toBe("workspace:search.error");
  });
});
