import { useRef } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useThemeStore } from "../../../stores/themeStore";
import { THREAD_VIEW_ACTIVE_ATTR } from "../useFloatingComposer";
import {
  CHAT_COLUMN_TIER_HYSTERESIS_PX,
  CHAT_COLUMN_TIER_MIN_WIDTH_PX,
  CHAT_NAV_GUTTER_ATTR,
  CHAT_TIER_ATTR,
} from "./constants";
import { ChatColumnContent } from "./ChatColumnContent";
import {
  chatColumnContentClassName,
  useChatColumn,
  useChatColumnTier,
  type ChatColumnLayout,
} from "./useChatColumnTier";

const WIDE = CHAT_COLUMN_TIER_MIN_WIDTH_PX.wide;

const observers: { callback: ResizeObserverCallback; disconnect: ReturnType<typeof vi.fn> }[] = [];

function resize(width: number) {
  const latest = observers[observers.length - 1];
  act(() =>
    latest.callback(
      [
        { contentRect: { width }, borderBoxSize: [{ inlineSize: width }] },
      ] as unknown as ResizeObserverEntry[],
      {} as ResizeObserver,
    ),
  );
}

function Probe({ enabled }: { enabled: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const tier = useChatColumnTier(ref, enabled);
  return <div ref={ref} data-testid="column" data-tier={tier} />;
}

function RootedProbe({ enabled }: { enabled: boolean }) {
  return (
    <div data-testid="root" {...{ [THREAD_VIEW_ACTIVE_ATTR]: "true" }}>
      <Probe enabled={enabled} />
    </div>
  );
}

let lastLayout: ChatColumnLayout | null = null;

function ColumnProbe({ compact, navVisible }: { compact: boolean; navVisible: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  lastLayout = useChatColumn(ref, compact, false, navVisible);
  return <div ref={ref} data-testid="column" />;
}

function RootedColumn(props: { compact: boolean; navVisible: boolean }) {
  return (
    <div data-testid="root" {...{ [THREAD_VIEW_ACTIVE_ATTR]: "true" }}>
      <ColumnProbe {...props} />
    </div>
  );
}

function tierOf(view: ReturnType<typeof render>) {
  return view.getByTestId("column").dataset.tier;
}

beforeEach(() => {
  observers.length = 0;
  useThemeStore.setState({ chatColumnWidth: "auto" });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      disconnect = vi.fn();
      constructor(callback: ResizeObserverCallback) {
        observers.push({ callback, disconnect: this.disconnect });
      }
      observe = vi.fn();
      unobserve = vi.fn();
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useChatColumnTier", () => {
  it("自动：按对话栏宽度在标准和宽之间进档、退档，再宽也不会到铺满", () => {
    const view = render(<Probe enabled />);
    expect(tierOf(view)).toBe("standard");
    resize(WIDE);
    expect(tierOf(view)).toBe("wide");
    resize(WIDE * 3);
    expect(tierOf(view)).toBe("wide");
    resize(WIDE / 2);
    expect(tierOf(view)).toBe("standard");
  });

  it("自动：退档有 24px 滞回", () => {
    const view = render(<Probe enabled />);
    resize(WIDE - CHAT_COLUMN_TIER_HYSTERESIS_PX);
    expect(tierOf(view)).toBe("standard");
    resize(WIDE);
    resize(WIDE - CHAT_COLUMN_TIER_HYSTERESIS_PX);
    expect(tierOf(view)).toBe("wide");
    resize(WIDE - CHAT_COLUMN_TIER_HYSTERESIS_PX - 1);
    expect(tierOf(view)).toBe("standard");
  });

  it("自动：宽度为 0（标签隐藏）时保持原档", () => {
    const view = render(<Probe enabled />);
    resize(WIDE);
    resize(0);
    expect(tierOf(view)).toBe("wide");
  });

  it("标准 / 宽固定，不量宽度", () => {
    for (const width of ["standard", "wide"] as const) {
      observers.length = 0;
      useThemeStore.setState({ chatColumnWidth: width });
      const view = render(<Probe enabled />);
      expect(observers).toHaveLength(0);
      expect(tierOf(view)).toBe(width);
      view.unmount();
    }
  });

  it("铺满固定为铺满，量宽度只用来给高度缓存分桶", () => {
    useThemeStore.setState({ chatColumnWidth: "fill" });
    const view = render(<Probe enabled />);
    expect(observers).toHaveLength(1);
    resize(WIDE / 2);
    expect(tierOf(view)).toBe("fill");
  });

  it("从自动切到手动档停止测量，切回自动重新量", () => {
    const view = render(<Probe enabled />);
    resize(WIDE);
    const first = observers[0];
    act(() => useThemeStore.getState().setChatColumnWidth("standard"));
    expect(tierOf(view)).toBe("standard");
    expect(first.disconnect).toHaveBeenCalled();
    act(() => useThemeStore.getState().setChatColumnWidth("auto"));
    expect(observers).toHaveLength(2);
    resize(CHAT_COLUMN_TIER_MIN_WIDTH_PX.wide);
    expect(tierOf(view)).toBe("wide");
  });

  it("紧凑模式恒为标准档，也不挂监听", () => {
    useThemeStore.setState({ chatColumnWidth: "fill" });
    const view = render(<Probe enabled={false} />);
    expect(observers).toHaveLength(0);
    expect(tierOf(view)).toBe("standard");
  });

  it("档位写到对话视图根节点上（标准档不挂），卸载后移除", () => {
    const view = render(<RootedProbe enabled />);
    const root = view.getByTestId("root");
    expect(root.hasAttribute(CHAT_TIER_ATTR)).toBe(false);
    resize(WIDE);
    expect(root.getAttribute(CHAT_TIER_ATTR)).toBe("wide");
    resize(WIDE / 2);
    expect(root.hasAttribute(CHAT_TIER_ATTR)).toBe(false);
    act(() => useThemeStore.getState().setChatColumnWidth("wide"));
    expect(root.getAttribute(CHAT_TIER_ATTR)).toBe("wide");
    act(() => useThemeStore.getState().setChatColumnWidth("fill"));
    expect(root.getAttribute(CHAT_TIER_ATTR)).toBe("fill");
    view.unmount();
    expect(root.hasAttribute(CHAT_TIER_ATTR)).toBe(false);
  });

  it("找不到根节点时不报错，只返回档位", () => {
    const view = render(<Probe enabled />);
    expect(() => resize(CHAT_COLUMN_TIER_MIN_WIDTH_PX.wide)).not.toThrow();
    expect(tierOf(view)).toBe("wide");
    expect(document.querySelector(`[${CHAT_TIER_ATTR}]`)).toBeNull();
  });
});

describe("useChatColumn：问题导航让位与高度缓存 key", () => {
  it("导航可见时根节点挂让位属性，不可见时不挂，卸载后移除", () => {
    const view = render(<RootedColumn compact={false} navVisible={false} />);
    const root = view.getByTestId("root");
    expect(root.hasAttribute(CHAT_NAV_GUTTER_ATTR)).toBe(false);
    view.rerender(<RootedColumn compact={false} navVisible />);
    expect(root.hasAttribute(CHAT_NAV_GUTTER_ATTR)).toBe(true);
    view.rerender(<RootedColumn compact={false} navVisible={false} />);
    expect(root.hasAttribute(CHAT_NAV_GUTTER_ATTR)).toBe(false);
    view.rerender(<RootedColumn compact={false} navVisible />);
    view.unmount();
    expect(root.hasAttribute(CHAT_NAV_GUTTER_ATTR)).toBe(false);
  });

  it("紧凑模式不限宽，也不让位", () => {
    const view = render(<RootedColumn compact navVisible />);
    expect(view.getByTestId("root").hasAttribute(CHAT_NAV_GUTTER_ATTR)).toBe(false);
  });

  it("layoutKey 包含生效档位与导航让位，铺满档含宽度分桶", () => {
    useThemeStore.setState({ chatColumnWidth: "wide" });
    const view = render(<RootedColumn compact={false} navVisible={false} />);
    const wideKey = lastLayout!.layoutKey;
    expect(wideKey).toContain("wide");
    view.rerender(<RootedColumn compact={false} navVisible />);
    expect(lastLayout!.layoutKey).not.toBe(wideKey);
    act(() => useThemeStore.getState().setChatColumnWidth("fill"));
    resize(1600);
    const fillKey = lastLayout!.layoutKey;
    expect(fillKey).toContain("fill");
    resize(1603);
    expect(lastLayout!.layoutKey).toBe(fillKey);
    resize(1640);
    expect(lastLayout!.layoutKey).not.toBe(fillKey);
  });
});

describe("ChatColumnContent", () => {
  it("内容列按紧凑/贴底取 class", () => {
    const view = render(
      <ChatColumnContent ref={null} column={{ layoutKey: "k", className: "probe-class" }}>
        <span data-testid="child" />
      </ChatColumnContent>,
    );
    expect(view.getByTestId("child").parentElement?.className).toBe("probe-class");
    expect(chatColumnContentClassName(false, false)).toContain("max-w-chat mx-auto pt-8");
    expect(chatColumnContentClassName(true, true)).toContain("max-w-none pt-4");
    expect(chatColumnContentClassName(true, true)).toContain(
      "flex min-h-full flex-col justify-end",
    );
  });
});
