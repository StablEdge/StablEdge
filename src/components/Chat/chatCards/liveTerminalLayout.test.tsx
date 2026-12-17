import { act, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LIVE_TERMINAL_SCROLLBACK,
  filledViewportRows,
  lastContentRow,
  planFit,
  planTail,
  useLiveTerminalLayout,
  type LayoutBuffer,
  type LayoutTerminal,
  type LiveTerminalLayoutMode,
} from "./liveTerminalLayout";

const CELL = 20;

function fakeBuffer(
  lines: string[],
  cursor: { baseY: number; cursorY: number },
  viewportY = cursor.baseY,
): LayoutBuffer {
  return {
    baseY: cursor.baseY,
    cursorY: cursor.cursorY,
    viewportY,
    length: lines.length,
    getLine: (y: number) =>
      y >= 0 && y < lines.length
        ? ({ translateToString: () => lines[y] } as unknown as ReturnType<LayoutBuffer["getLine"]>)
        : undefined,
  };
}

type Listener = () => void;

class FakeTerminal {
  rows: number;
  element: HTMLElement;
  buffer: { active: LayoutBuffer };
  private listeners: Listener[] = [];

  constructor(rows: number, buffer: LayoutBuffer) {
    this.rows = rows;
    this.buffer = { active: buffer };
    this.element = document.createElement("div");
    const screen = document.createElement("div");
    screen.className = "xterm-screen";
    screen.style.height = `${rows * CELL}px`;
    this.element.appendChild(screen);
  }

  private subscribe = (listener: Listener) => {
    this.listeners.push(listener);
    return { dispose: () => (this.listeners = this.listeners.filter((l) => l !== listener)) };
  };

  onWriteParsed = this.subscribe;
  onResize = this.subscribe;
  onScroll = this.subscribe;

  emit(buffer: LayoutBuffer) {
    this.buffer = { active: buffer };
    this.listeners.forEach((listener) => listener());
  }

  get listenerCount() {
    return this.listeners.length;
  }
}

function Harness({ term, mode }: { term: FakeTerminal; mode: LiveTerminalLayoutMode }) {
  const [clip, setClip] = useState<HTMLDivElement | null>(null);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  useLiveTerminalLayout(term as unknown as LayoutTerminal, clip, host, mode);
  return (
    <div ref={setClip} data-testid="clip">
      <div ref={setHost} data-testid="host" />
    </div>
  );
}

describe("liveTerminalLayout 纯计算", () => {
  it("lastContentRow：至少到光标行，光标上移时取下方最后一行有内容的行", () => {
    expect(lastContentRow(fakeBuffer(["a", "b", ""], { baseY: 0, cursorY: 2 }))).toBe(2);
    expect(lastContentRow(fakeBuffer(["a", "b", "c", ""], { baseY: 0, cursorY: 0 }))).toBe(2);
  });

  it("planFit：高度 = 已输出行数 × 行高，末尾空光标行不露出", () => {
    const style = planFit(fakeBuffer(["a", "b", "c", ""], { baseY: 0, cursorY: 3 }), CELL);
    expect(style).toEqual({ clipHeight: "60px", hostHeight: "80px", hostTop: "" });
    const noBlank = planFit(fakeBuffer(["a", "b", "c"], { baseY: 0, cursorY: 2 }), CELL);
    expect(noBlank.clipHeight).toBe("60px");
    expect(noBlank.hostHeight).toBe("60px");
  });

  it("planFit：行数以回滚上限封顶", () => {
    const lines = Array.from({ length: LIVE_TERMINAL_SCROLLBACK + 50 }, () => "x");
    const style = planFit(fakeBuffer(lines, { baseY: lines.length - 1, cursorY: 0 }), 1);
    expect(style.hostHeight).toBe(`${LIVE_TERMINAL_SCROLLBACK}px`);
  });

  it("filledViewportRows：只数到画面里最后一行有效输出", () => {
    const buffer = fakeBuffer(["0", "1", "2", "3", "4", "5", ""], { baseY: 1, cursorY: 5 });
    expect(filledViewportRows(buffer, 6)).toBe(5);
    expect(filledViewportRows(fakeBuffer(["", ""], { baseY: 0, cursorY: 0 }), 2)).toBe(0);
  });

  it("planTail：最后一行有效输出贴底，空光标行落到裁切区外", () => {
    // 裁切 4 行，宿主 6 行；画面 6 行里前 5 行有内容，末行是光标空行 → 上移 1 行。
    const buffer = fakeBuffer(["0", "1", "2", "3", "4", "5", ""], { baseY: 1, cursorY: 5 });
    expect(planTail(buffer, 6, 4 * CELL, CELL)).toEqual({
      clipHeight: "",
      hostHeight: "120px",
      hostTop: "-20px",
    });
  });

  it("planTail：内容不足一屏时不上移", () => {
    const buffer = fakeBuffer(["a", "b", ""], { baseY: 0, cursorY: 2 });
    expect(planTail(buffer, 6, 4 * CELL, CELL).hostTop).toBe("");
  });

  it("planTail：rows 还没缩回宿主高度时先不偏移", () => {
    const lines = Array.from({ length: 30 }, (_, i) => String(i));
    const buffer = fakeBuffer(lines, { baseY: 10, cursorY: 19 });
    expect(planTail(buffer, 20, 4 * CELL, CELL).hostTop).toBe("");
  });
});

describe("useLiveTerminalLayout", () => {
  let frames: FrameRequestCallback[] = [];
  beforeEach(() => {
    frames = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const flush = () =>
    act(() => {
      const pending = frames;
      frames = [];
      pending.forEach((cb) => cb(0));
    });

  it("fit：挂载即按行数设高，新输出到来时随之增长", () => {
    const term = new FakeTerminal(3, fakeBuffer(["a", "b", ""], { baseY: 0, cursorY: 2 }));
    const { getByTestId } = render(<Harness term={term} mode="fit" />);
    expect(getByTestId("clip").style.height).toBe("40px");
    expect(getByTestId("host").style.height).toBe("60px");

    term.emit(fakeBuffer(["a", "b", "c", "d", "e"], { baseY: 0, cursorY: 4 }));
    flush();
    expect(getByTestId("clip").style.height).toBe("100px");
    expect(getByTestId("host").style.height).toBe("100px");
  });

  it("fixed：不改 style、不订阅事件；从 fit 切回 fixed 时清掉内联高度", () => {
    const term = new FakeTerminal(3, fakeBuffer(["a", "b", "c"], { baseY: 0, cursorY: 2 }));
    const { getByTestId, rerender } = render(<Harness term={term} mode="fit" />);
    expect(getByTestId("host").style.height).toBe("60px");
    rerender(<Harness term={term} mode="fixed" />);
    expect(getByTestId("clip").style.height).toBe("");
    expect(getByTestId("host").style.height).toBe("");
    expect(term.listenerCount).toBe(0);
  });
});
