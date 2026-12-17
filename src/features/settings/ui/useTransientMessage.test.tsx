import { act, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SettingsStatusLine } from "./SettingsRows";
import { transientSuccess, useTransientMessage } from "./useTransientMessage";

/**
 * V7：设置页一次性提示的两种语气。
 * 普通字符串一律按错误（红字 InlineAlert）；只有 `transientSuccess(...)` 包过的才闪灰字。
 */
describe("useTransientMessage 语气", () => {
  it("普通字符串按错误处理", () => {
    const { result } = renderHook(() => useTransientMessage());
    act(() => result.current.show("保存失败"));
    expect(result.current.message).toBe("保存失败");
    expect(result.current.tone).toBe("error");
  });

  it("transientSuccess 按成功处理", () => {
    const { result } = renderHook(() => useTransientMessage());
    act(() => result.current.show(transientSuccess("已保存")));
    expect(result.current.message).toBe("已保存");
    expect(result.current.tone).toBe("success");
  });
});

describe("SettingsStatusLine 渲染", () => {
  it("成功是灰字，不是告警", () => {
    render(<SettingsStatusLine message="已保存" tone="success" />);
    const line = screen.getByTestId("settings-status-success");
    expect(line).toHaveTextContent("已保存");
    expect(line.className).toContain("text-fg-subtle");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("失败是红字告警", () => {
    render(<SettingsStatusLine message="保存失败" tone="error" />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("保存失败");
    expect(screen.getByTestId("settings-status-error")).toBeInTheDocument();
    expect(screen.queryByTestId("settings-status-success")).toBeNull();
  });

  it("没有消息时不占位", () => {
    const { container } = render(<SettingsStatusLine message={null} tone="error" />);
    expect(container).toBeEmptyDOMElement();
  });
});
