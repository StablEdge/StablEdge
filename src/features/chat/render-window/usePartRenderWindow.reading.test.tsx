// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePartRenderWindow } from "./usePartRenderWindow";
import { bindReadingLock } from "./readingPosition";

let intersect: () => void;
const ROW = 30;
const TOP = 100;
const HEIGHT = 640;
const FIRST = 29;

beforeEach(() => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        intersect = () => callback([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

interface SliceProps {
  count: number;
  markdown?: boolean;
}

function Slice({ count, markdown }: SliceProps) {
  const options = markdown ? { threshold: 4, initial: 4, batch: 3 } : undefined;
  const slice = usePartRenderWindow("answer", count, true, options);
  return (
    <div data-testid="root" style={{ overflowY: "auto" }}>
      <div ref={slice.rootRef} data-start={slice.start}>
        {slice.hasEarlier && (
          <button ref={slice.sentinelRef} onClick={slice.loadEarlier} data-testid="earlier" />
        )}
        {Array.from({ length: count - slice.start }, (_, i) => {
          const id = slice.start + i;
          return <div key={id} data-row={id} />;
        })}
      </div>
      <button onClick={slice.showAll} data-testid="find" />
    </div>
  );
}

function mount(count = 61, markdown = false) {
  const view = render(<Slice count={count} markdown={markdown} />);
  const root = screen.getByTestId("root");
  const button = screen.getByTestId("earlier");
  const start = () => Number(root.firstElementChild?.getAttribute("data-start"));
  const first = button.nextElementSibling!;
  Object.defineProperty(root, "clientHeight", { value: HEIGHT });
  Object.defineProperty(root, "scrollHeight", { get: () => 2000 + (count - start()) * ROW });
  root.scrollTop = 1070;
  root.getBoundingClientRect = () => new DOMRect(0, TOP, 500, HEIGHT);
  let edge = TOP + 238;
  button.getBoundingClientRect = () => new DOMRect(0, edge, 500, ROW);
  const initial = start();
  first.getBoundingClientRect = () =>
    new DOMRect(0, 1070 - root.scrollTop + edge + ROW * (1 + initial - start()), 500, ROW);
  const observeAt = (y: number) => {
    edge = y;
    act(() => intersect());
  };
  return { view, root, button, first, start, observeAt };
}

describe("长回复开头补载", () => {
  it("向下滚过已露出的正文不连补 24 + 5，按钮可分批补，查找仍可放回全部", () => {
    const { first, root, button, start, observeAt } = mount();
    const before = first.getBoundingClientRect().top;
    expect(start()).toBe(FIRST);
    observeAt(TOP + 238);
    observeAt(TOP + 238);
    expect(start()).toBe(FIRST);
    expect(first.getBoundingClientRect().top).toBe(before);
    expect(root.scrollTop).toBe(1070);
    fireEvent.click(button);
    expect(start()).toBe(5);
    observeAt(TOP + 238);
    expect(start()).toBe(5);
    fireEvent.click(screen.getByTestId("find"));
    expect(start()).toBe(0);
  });

  it("正文尚未露出时可一次备好开头，超长回复不全挂载", () => {
    const short = mount();
    short.observeAt(TOP + HEIGHT + 10);
    expect(short.start()).toBe(0);
    expect(short.root.scrollTop).toBe(1070);
    short.view.rerender(<Slice count={62} />);
    expect(short.start()).toBe(0);
    short.root.scrollTop = short.root.scrollHeight - short.root.clientHeight;
    short.view.rerender(<Slice count={63} />);
    expect(short.start()).toBe(31);
    short.view.unmount();
    const long = mount(200);
    long.observeAt(TOP + HEIGHT + 10);
    expect(long.start()).toBe(168);
  });

  it("上翻至哨兵仍在上方时补一批，原首行不动，过期交叉通知无效", () => {
    const { first, root, start, observeAt } = mount();
    const previous = intersect;
    observeAt(TOP - ROW - 5);
    expect(start()).toBe(5);
    expect(root.scrollTop).toBe(1070 + 24 * ROW);
    expect(first.getBoundingClientRect().top).toBe(TOP - 5);
    act(() => previous());
    expect(start()).toBe(5);
  });

  it("长 Markdown 行同样不在可见正文上方自动补载，回看时新增一行不裁顶", () => {
    const { root, view, start, observeAt } = mount(10, true);
    observeAt(TOP + 50);
    expect(start()).toBe(6);
    const lock = { current: true };
    const unbind = bindReadingLock(root, lock);
    root.scrollTop = root.scrollHeight - root.clientHeight;
    view.rerender(<Slice count={11} markdown />);
    expect(start()).toBe(6);
    lock.current = false;
    view.rerender(<Slice count={12} markdown />);
    expect(start()).toBe(8);
    unbind();
  });
});
