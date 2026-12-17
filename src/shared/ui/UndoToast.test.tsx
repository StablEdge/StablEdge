import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UndoToastHost } from "./UndoToast";
import {
  dismissUndoToast,
  showUndoToast,
  UNDO_TOAST_DEFAULT_MS,
  useUndoToastStore,
} from "./undoToastStore";

beforeEach(() => {
  vi.useFakeTimers();
  useUndoToastStore.setState({ current: null });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("UndoToast 可撤销轻提示", () => {
  it("显示文案与动作，点动作执行回调并收起，离场回调只调一次", () => {
    const undo = vi.fn();
    const onClose = vi.fn();
    render(<UndoToastHost />);
    act(() => {
      showUndoToast({
        message: "已归档「x」",
        actions: [{ key: "undo", label: "撤销", onSelect: undo }],
        onClose,
      });
    });
    expect(screen.getByTestId("undo-toast")).toHaveTextContent("已归档「x」");
    fireEvent.click(screen.getByRole("button", { name: "撤销" }));
    expect(undo).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("undo-toast")).toBeNull();
  });

  it("到时自动收起；新提示顶掉旧提示并重新计时", () => {
    const firstClose = vi.fn();
    render(<UndoToastHost />);
    act(() => void showUndoToast({ message: "一", onClose: firstClose }));
    act(() => vi.advanceTimersByTime(UNDO_TOAST_DEFAULT_MS - 1000));
    act(() => void showUndoToast({ message: "二", testId: "second" }));
    expect(firstClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("一")).toBeNull();
    act(() => vi.advanceTimersByTime(UNDO_TOAST_DEFAULT_MS - 1));
    expect(screen.getByTestId("second")).toBeTruthy();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByTestId("second")).toBeNull();
  });

  it("按序号收起只收当前那条", () => {
    render(<UndoToastHost />);
    let first = 0;
    act(() => {
      first = showUndoToast({ message: "一" });
      showUndoToast({ message: "二" });
    });
    act(() => dismissUndoToast(first));
    expect(screen.getByText("二")).toBeTruthy();
    act(() => dismissUndoToast());
    expect(screen.queryByText("二")).toBeNull();
  });

  it("多处挂载 Host 也只渲染一条", () => {
    render(
      <>
        <UndoToastHost />
        <UndoToastHost />
      </>,
    );
    act(() => void showUndoToast({ message: "唯一" }));
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  it("后挂的 Host 渲染（设置页盖过隐藏着的侧栏），它卸载后交回先挂的", () => {
    render(
      <div data-testid="sidebar">
        <UndoToastHost />
      </div>,
    );
    const settings = render(
      <div data-testid="settings">
        <UndoToastHost />
      </div>,
    );
    // 提示经 portal 挂到 body，看不出是哪个 Host 渲染的，只能按登记顺序核对谁是当前渲染者。
    const [sidebarHost, settingsHost] = useUndoToastStore.getState().hosts;
    act(() => void showUndoToast({ message: "接力" }));
    expect(useUndoToastStore.getState().hosts.at(-1)).toBe(settingsHost);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("接力");
    settings.unmount();
    expect(useUndoToastStore.getState().hosts).toEqual([sidebarHost]);
    expect(screen.getByRole("status")).toHaveTextContent("接力");
  });
});
