import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DockChip } from "./DockChip";
import { DockChipHost } from "./DockChipHost";

/** 伸缩过渡类里的属性段；整串含空格，按这一段判断有没有挂上。 */
const STRETCH = "transition-[left,top,width]";
const HOST_TEST_ID = "composer-dock";

let hostWidth = 720;
const observers: FakeResizeObserver[] = [];

class FakeResizeObserver {
  targets: Element[] = [];
  private readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    observers.push(this);
  }
  observe(target: Element) {
    this.targets.push(target);
  }
  unobserve() {}
  disconnect() {
    this.targets = [];
  }
  fire() {
    this.callback([], this as unknown as ResizeObserver);
  }
}

const clientWidthDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth");

/** 模拟浏览器在绘制前送达 RO 回调（宽度或高度变了）。 */
function resizeHost(width: number) {
  hostWidth = width;
  const host = screen.getByTestId(HOST_TEST_ID);
  act(() => {
    for (const observer of observers) {
      if (observer.targets.includes(host)) observer.fire();
    }
  });
}

function wrapperOf(testId: string): HTMLElement {
  return screen.getByTestId(testId);
}

function renderDock() {
  return render(
    <DockChipHost>
      <DockChip
        kind="integration"
        testId="chip-integration"
        icon={<span />}
        segments={[{ id: "title", content: "integration" }]}
        bubble={{ title: "integration" }}
      />
      <DockChip
        kind="changes"
        testId="chip-changes"
        icon={<span />}
        segments={[{ id: "title", content: "changes" }]}
        bubble={{ title: "changes" }}
      >
        <p>body</p>
      </DockChip>
    </DockChipHost>,
  );
}

beforeEach(() => {
  hostWidth = 720;
  observers.length = 0;
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  Object.defineProperty(Element.prototype, "clientWidth", {
    configurable: true,
    get(this: Element) {
      return this.getAttribute("data-testid") === HOST_TEST_ID ? hostWidth : 0;
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (clientWidthDescriptor) {
    Object.defineProperty(Element.prototype, "clientWidth", clientWidthDescriptor);
  } else {
    Reflect.deleteProperty(Element.prototype, "clientWidth");
  }
});

describe("DockChipHost 跟随对话列宽度", () => {
  it("只有高度变化（宽度没变）时不动过渡", () => {
    renderDock();
    expect(wrapperOf("chip-changes").className).toContain(STRETCH);
    resizeHost(720);
    expect(wrapperOf("chip-changes").className).toContain(STRETCH);
  });

  it("宽度变化在 RO 回调里同步提交，这一次不走伸缩过渡", () => {
    renderDock();
    // 两个胶囊一行：(720 - 6) / 2 = 357，changes 排第二个。
    expect(wrapperOf("chip-changes").style.width).toBe("357px");
    expect(wrapperOf("chip-changes").style.left).toBe("363px");

    resizeHost(1100);
    const changes = wrapperOf("chip-changes");
    expect(changes.style.width).toBe("547px");
    expect(changes.style.left).toBe("553px");
    expect(changes.className).not.toContain(STRETCH);
    expect(wrapperOf("chip-integration").className).not.toContain(STRETCH);
  });

  it("变宽之后悬停，伸缩过渡回来", () => {
    renderDock();
    resizeHost(1100);
    fireEvent.mouseEnter(wrapperOf("chip-changes"));
    expect(wrapperOf("chip-changes").className).toContain(STRETCH);
  });

  it("改动泡泡铺满停靠条：不在第一个位置时也从停靠条左边开始，随宽度变", () => {
    renderDock();
    const changes = wrapperOf("chip-changes");
    fireEvent.click(within(changes).getAllByRole("button")[0]);
    const bubble = within(changes).getByRole("dialog");
    expect(bubble.style.width).toBe("720px");
    expect(bubble.style.left).toBe("-363px");

    resizeHost(1100);
    expect(bubble.style.width).toBe("1100px");
    expect(bubble.style.left).toBe("-553px");
  });
});

/** 待确认 + 另外 3 个胶囊；reserved 模拟待确认答完后隐身占位到下一轮。 */
function decisionDock(reserved: boolean, settled = false) {
  const chip = (kind: "decision" | "changes" | "integration" | "subagent") => (
    <DockChip
      kind={kind}
      testId={`chip-${kind}`}
      icon={<span />}
      attention={kind === "decision" && !settled}
      reserved={kind === "decision" && reserved}
      settled={kind === "decision" && settled}
      segments={[{ id: "title", content: kind }]}
      bubble={{ title: kind }}
    />
  );
  return (
    <DockChipHost>
      {chip("decision")}
      {chip("changes")}
      {chip("integration")}
      {chip("subagent")}
    </DockChipHost>
  );
}

describe("DockChipHost 待确认答完后的占位", () => {
  it("4 个胶囊答完第一个，剩下 3 个从左边排起不留空位，停靠条高度不变", () => {
    const view = render(decisionDock(false));
    expect(wrapperOf("chip-changes").style.left).toBe("181.5px");
    const height = screen.getByTestId(HOST_TEST_ID).style.height;

    view.rerender(decisionDock(true));
    // 三个一行：(720 - 2 × 6) / 3 = 236。
    expect(wrapperOf("chip-changes").style.left).toBe("0px");
    expect(wrapperOf("chip-changes").style.width).toBe("236px");
    expect(wrapperOf("chip-subagent").style.left).toBe("484px");
    expect(wrapperOf("chip-decision").style.width).toBe("0px");
    expect(screen.getByTestId(HOST_TEST_ID).style.height).toBe(height);
  });

  it("待确认出现、答完反复多次，空位不会越积越多", () => {
    const view = render(decisionDock(true));
    for (let i = 0; i < 3; i++) {
      view.rerender(decisionDock(false));
      view.rerender(decisionDock(true));
    }
    expect(wrapperOf("chip-changes").style.left).toBe("0px");
    expect(wrapperOf("chip-subagent").style.left).toBe("484px");
  });

  it("待确认是品牌色实底、前景白字，没有边框和描边，胶囊里不出现黄色", () => {
    render(decisionDock(false));
    const chip = within(wrapperOf("chip-decision")).getAllByRole("button")[0];
    const classes = chip.className.split(/\s+/);
    expect(classes).toContain("bg-brand");
    expect(classes.filter((c) => /^(border|outline)(?!-none$)/.test(c))).toEqual([]);
    expect(chip.innerHTML).toContain("text-on-accent");
    expect(wrapperOf("chip-decision").outerHTML).not.toMatch(/warning|yellow|amber|brand-soft/);
  });

  it("已处理提示态：可见、占着原位、不可点，其余胶囊不动（P-008）", () => {
    const view = render(decisionDock(false));
    const height = screen.getByTestId(HOST_TEST_ID).style.height;
    view.rerender(decisionDock(false, true));
    const decision = wrapperOf("chip-decision");
    expect(decision.className).not.toContain("invisible");
    expect(decision.hasAttribute("inert")).toBe(true);
    expect(decision.getAttribute("aria-hidden")).toBeNull();
    // 四个一行：(720 - 3 × 6) / 4 = 175.5，和答完前一样。
    expect(decision.style.width).toBe("175.5px");
    expect(wrapperOf("chip-changes").style.left).toBe("181.5px");
    expect(screen.getByTestId(HOST_TEST_ID).style.height).toBe(height);
  });

  it("窄宽度叠压时答完，剩下的也从左边起排", () => {
    hostWidth = 160;
    const view = render(decisionDock(false));
    view.rerender(decisionDock(true));
    expect(wrapperOf("chip-changes").style.left).toBe("0px");
    expect(wrapperOf("chip-decision").style.width).toBe("0px");
  });
});
