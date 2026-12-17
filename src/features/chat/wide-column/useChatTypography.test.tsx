import { useRef } from "react";
import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useThemeStore } from "../../../stores/themeStore";
import { THREAD_VIEW_ACTIVE_ATTR } from "../useFloatingComposer";
import { CHAT_FONT_FAMILY_ATTR, CHAT_FONT_FAMILY_VAR } from "./constants";
import { chatFontFamilyStack, useChatTypography } from "./useChatTypography";

function Probe() {
  const ref = useRef<HTMLDivElement>(null);
  const key = useChatTypography(ref);
  return <div ref={ref} data-testid="column" data-key={key} />;
}

function Rooted() {
  return (
    <div data-testid="root" {...{ [THREAD_VIEW_ACTIVE_ATTR]: "true" }}>
      <Probe />
    </div>
  );
}

beforeEach(() => {
  useThemeStore.setState({ fontSize: "md", chatFontFamily: "default" });
  document.documentElement.removeAttribute("style");
});

describe("useChatTypography", () => {
  it("默认不覆盖任何东西", () => {
    const view = render(<Rooted />);
    const root = view.getByTestId("root");
    expect(root.hasAttribute(CHAT_FONT_FAMILY_ATTR)).toBe(false);
    expect(root.style.length).toBe(0);
  });

  it("对话字体只写在对话视图根节点上，不碰 <html>，也不再覆盖字号", () => {
    const view = render(<Rooted />);
    const root = view.getByTestId("root");
    act(() => useThemeStore.getState().setChatFontFamily("serif"));
    expect(root.getAttribute(CHAT_FONT_FAMILY_ATTR)).toBe("serif");
    expect(root.style.getPropertyValue(CHAT_FONT_FAMILY_VAR)).toBe(chatFontFamilyStack("serif"));
    expect(root.style.length).toBe(1);
    expect(document.documentElement.style.getPropertyValue(CHAT_FONT_FAMILY_VAR)).toBe("");
  });

  it("切回默认后清掉根节点上的覆盖", () => {
    const view = render(<Rooted />);
    const root = view.getByTestId("root");
    act(() => useThemeStore.getState().setChatFontFamily("mono"));
    act(() => useThemeStore.getState().setChatFontFamily("default"));
    expect(root.hasAttribute(CHAT_FONT_FAMILY_ATTR)).toBe(false);
    expect(root.style.getPropertyValue(CHAT_FONT_FAMILY_VAR)).toBe("");
  });

  it("返回的 key 随全局字号、对话字体变化（用来作废轮次实测高度）", () => {
    const view = render(<Rooted />);
    const column = () => view.getByTestId("column").dataset.key;
    const initial = column();
    act(() => useThemeStore.getState().setChatFontFamily("mono"));
    const afterFamily = column();
    expect(afterFamily).not.toBe(initial);
    act(() => useThemeStore.getState().setFontSize("xl"));
    expect(column()).not.toBe(afterFamily);
  });

  it("「系统默认」不给字体栈", () => {
    expect(chatFontFamilyStack("default")).toBeNull();
  });
});
