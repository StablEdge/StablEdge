import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsNumberRow } from "./SettingsRows";
import { SETTINGS_NUMBER_DEBOUNCE_MS } from "./useNumberDraft";

/** X2：数字输入停顿后即时生效；越界半成品不提交，失焦时夹取。 */
describe("SettingsNumberRow 即时生效", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(value = 120) {
    const onCommit = vi.fn();
    render(
      <SettingsNumberRow title="等待时间" value={value} min={60} max={360} onCommit={onCommit} />,
    );
    return { onCommit, input: screen.getByRole("spinbutton", { name: "等待时间" }) };
  }

  it("停顿后自动提交合法值，只提交一次", () => {
    const { onCommit, input } = setup();
    fireEvent.change(input, { target: { value: "200" } });
    expect(onCommit).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(SETTINGS_NUMBER_DEBOUNCE_MS));
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(200);

    // 已经提交过的值，失焦不再重复提交。
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it("连续键入只提交最后的值", () => {
    const { onCommit, input } = setup();
    fireEvent.change(input, { target: { value: "90" } });
    act(() => vi.advanceTimersByTime(SETTINGS_NUMBER_DEBOUNCE_MS / 2));
    fireEvent.change(input, { target: { value: "300" } });
    act(() => vi.advanceTimersByTime(SETTINGS_NUMBER_DEBOUNCE_MS));
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(300);
  });

  it("越界值不自动提交，失焦时夹取到区间内", () => {
    const { onCommit, input } = setup();
    fireEvent.change(input, { target: { value: "500" } });
    act(() => vi.advanceTimersByTime(SETTINGS_NUMBER_DEBOUNCE_MS * 2));
    expect(onCommit).not.toHaveBeenCalled();

    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledWith(360);
    expect(input).toHaveValue(360);
  });

  it("非数字失焦后回到原值，不提交", () => {
    const { onCommit, input } = setup();
    fireEvent.change(input, { target: { value: "" } });
    act(() => vi.advanceTimersByTime(SETTINGS_NUMBER_DEBOUNCE_MS));
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
    expect(input).toHaveValue(120);
  });
});
