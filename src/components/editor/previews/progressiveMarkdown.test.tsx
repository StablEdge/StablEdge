import { act, renderHook } from "@testing-library/react";
import type { RefObject } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PROGRESSIVE_FRAME_BUDGET_MS,
  PROGRESSIVE_MAX_STEP_GROWTH,
  PROGRESSIVE_MIN_STEP,
  PROGRESSIVE_STALL_MS,
} from "./constants";
import {
  PROGRESSIVE_MIN_CHARS,
  nextProgressiveStep,
  shouldRenderProgressively,
  splitMarkdownChunks,
  useProgressiveReveal,
} from "./progressiveMarkdown";

/** 测试里一帧的时长（ms），只用来推进假时钟。 */
const FRAME_MS = 16;
const CHUNK_START_CONTINUATION_RE = /^(?:[ \t]|[-+*][ \t]|\d+[.)][ \t])/;

describe("splitMarkdownChunks", () => {
  it("cuts only at blank lines outside fences and round-trips exactly", () => {
    const table = Array.from({ length: 40 }, (_, i) => `| r${i} | ${"x".repeat(30)} |`).join("\n");
    const fence = "```\n" + Array.from({ length: 30 }, () => "code line\n\n").join("") + "```";
    const body = [`# A\n\n${"p ".repeat(80)}`, table, fence, `## B\n\n${"q ".repeat(80)}`].join(
      "\n\n",
    );
    const chunks = splitMarkdownChunks(body, 200);
    expect(chunks.join("")).toBe(body);
    expect(chunks.length).toBeGreaterThan(2);
    for (const chunk of chunks) {
      // 表格与代码围栏不会被切开
      expect((chunk.match(/```/g) ?? []).length % 2).toBe(0);
      if (chunk.includes("| r0 |")) expect(chunk).toContain("| r39 |");
    }
  });

  it("returns the body as one chunk when short", () => {
    expect(splitMarkdownChunks("hello", 200)).toEqual(["hello"]);
  });

  it("returns a single empty chunk for an empty body", () => {
    expect(splitMarkdownChunks("", 200)).toEqual([""]);
  });

  it("round-trips CRLF line endings", () => {
    const body = Array.from({ length: 6 }, (_, i) => `para ${i} ${"w ".repeat(20)}`).join(
      "\r\n\r\n",
    );
    const chunks = splitMarkdownChunks(body, 40);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join("")).toBe(body);
  });

  it("keeps the last chunk without a trailing newline", () => {
    expect(splitMarkdownChunks("p1\n\np2\n\np3", 1)).toEqual(["p1\n", "\np2\n", "\np3"]);
  });

  it("does not cut a ~~~ fence that contains ``` lines and blank lines", () => {
    const tilde = "~~~\n```\n\ninner\n\n```\n\nmore\n~~~";
    const longer = "````\n```\n\nx\n````";
    const body = `intro\n\n${tilde}\n\nmiddle\n\n${longer}\n\nafter\n`;
    const chunks = splitMarkdownChunks(body, 1);
    expect(chunks.join("")).toBe(body);
    expect(chunks.some((chunk) => chunk.includes(tilde))).toBe(true);
    expect(chunks.some((chunk) => chunk.includes(longer))).toBe(true);
  });

  it("does not cut a $$ math block, but treats a one-line $$ … $$ as complete", () => {
    const math = "$$\na\n\nb\n$$";
    const body = `intro\n\n${math}\n\n$$ x $$\n\nnext\n\nlast\n`;
    const chunks = splitMarkdownChunks(body, 1);
    expect(chunks.join("")).toBe(body);
    expect(chunks.some((chunk) => chunk.includes(math))).toBe(true);
    expect(chunks.some((chunk) => chunk.startsWith("\nnext"))).toBe(true);
  });

  it("does not cut inside an HTML <details> container", () => {
    const details = "<details>\n<summary>s</summary>\n\nbody\n\n</details>";
    const body = `intro\n\n${details}\n\nafter\n`;
    const chunks = splitMarkdownChunks(body, 1);
    expect(chunks.join("")).toBe(body);
    expect(chunks.some((chunk) => chunk.includes(details))).toBe(true);
    expect(chunks.at(-1)).toBe("\nafter\n");
  });

  it("never starts a chunk with a list item or an indented line", () => {
    const list = "- a\n\n- b\n\n    code\n\n  continued\n\n1. one\n\n2) two\n";
    const body = `intro\n\n${list}\nend\n`;
    const chunks = splitMarkdownChunks(body, 1);
    expect(chunks).toEqual([`intro\n\n${list}`, "\nend\n"]);
    for (const chunk of chunks.slice(1)) {
      expect(chunk.replace(/^\r?\n/, "")).not.toMatch(CHUNK_START_CONTINUATION_RE);
    }
  });
});

describe("shouldRenderProgressively", () => {
  const big = "x".repeat(PROGRESSIVE_MIN_CHARS);

  it("only for large documents", () => {
    expect(shouldRenderProgressively(big)).toBe(true);
    expect(shouldRenderProgressively("x".repeat(PROGRESSIVE_MIN_CHARS - 1))).toBe(false);
    expect(shouldRenderProgressively("small")).toBe(false);
  });

  it("not when reference links or footnotes are defined", () => {
    expect(shouldRenderProgressively(`${big}\n\n[ref]: https://example.com\n`)).toBe(false);
    expect(shouldRenderProgressively(`${big}\n\n[^1]: note\n`)).toBe(false);
  });
});

describe("nextProgressiveStep", () => {
  it("fits the step to the frame budget", () => {
    expect(nextProgressiveStep(8, 8, 8)).toBe(8);
    expect(nextProgressiveStep(4, 8, 8)).toBe(4);
  });

  it("caps growth relative to the previous step", () => {
    expect(nextProgressiveStep(2, 1, 8)).toBe(2 * PROGRESSIVE_MAX_STEP_GROWTH);
    expect(nextProgressiveStep(1, 2)).toBeLessThanOrEqual(PROGRESSIVE_MAX_STEP_GROWTH);
  });

  it("falls back to one chunk when a batch overruns the budget", () => {
    expect(nextProgressiveStep(8, 40, 8)).toBe(PROGRESSIVE_MIN_STEP);
    expect(nextProgressiveStep(4, 100, 8)).toBe(PROGRESSIVE_MIN_STEP);
  });

  it("handles a zero or negative measured cost", () => {
    expect(nextProgressiveStep(1, 0, 8)).toBe(PROGRESSIVE_MAX_STEP_GROWTH);
    expect(nextProgressiveStep(1, -1, 8)).toBe(PROGRESSIVE_MAX_STEP_GROWTH);
  });
});

describe("useProgressiveReveal", () => {
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrameId = 0;
  let now = 0;
  let container: HTMLDivElement;
  let originalRaf: typeof requestAnimationFrame;
  let originalCaf: typeof cancelAnimationFrame;

  beforeEach(() => {
    frames.clear();
    nextFrameId = 0;
    now = 0;
    originalRaf = globalThis.requestAnimationFrame;
    originalCaf = globalThis.cancelAnimationFrame;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      nextFrameId += 1;
      frames.set(nextFrameId, callback);
      return nextFrameId;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      frames.delete(id);
    });
    vi.spyOn(performance, "now").mockImplementation(() => now);
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    vi.stubGlobal("requestAnimationFrame", originalRaf);
    vi.stubGlobal("cancelAnimationFrame", originalCaf);
    vi.restoreAllMocks();
    container.remove();
  });

  /** 推进到下一帧：时钟前进 elapsedMs，再执行这一帧排队的回调。 */
  async function nextFrame(elapsedMs: number = FRAME_MS) {
    now += elapsedMs;
    const due = [...frames.values()];
    frames.clear();
    await act(async () => {
      due.forEach((callback) => callback(now));
    });
  }

  /** 模拟上一批块花了 costMs 才落地：块容器出现新子节点。 */
  async function land(costMs: number) {
    now += costMs;
    await act(async () => {
      container.appendChild(document.createElement("section"));
      await Promise.resolve();
    });
  }

  function mount(total: number, enabled = true) {
    const ref: RefObject<HTMLElement | null> = { current: container };
    return renderHook(() => useProgressiveReveal(total, enabled, ref));
  }

  it("sizes the next batch from how fast the first chunk landed", async () => {
    const { result } = mount(10);
    expect(result.current).toEqual({ shown: 1, complete: false });
    await land(2);
    await nextFrame();
    // 首块 2ms：步长 1 → min(floor(1×8/2), 1×4) = 4，下一帧显示到 5。
    expect(result.current.shown).toBe(
      PROGRESSIVE_MIN_STEP + nextProgressiveStep(PROGRESSIVE_MIN_STEP, 2),
    );
    expect(result.current.shown).toBe(5);
  });

  it("does not add chunks while the previous batch has not landed", async () => {
    const { result } = mount(10);
    await land(2);
    await nextFrame();
    expect(result.current.shown).toBe(5);
    await nextFrame();
    await nextFrame();
    expect(result.current.shown).toBe(5);
    await land(1);
    await nextFrame();
    expect(result.current.shown).toBeGreaterThan(5);
  });

  it("shrinks back to one chunk per frame after a slow batch", async () => {
    const { result } = mount(10);
    await land(2);
    await nextFrame();
    expect(result.current.shown).toBe(5);
    await land(40);
    await nextFrame();
    expect(result.current.shown).toBe(6);
  });

  it("reveals 100 cheap chunks within the frame budget in far fewer than 100 frames", async () => {
    const { result } = mount(100);
    await land(1);
    let frameCount = 0;
    while (!result.current.complete && frameCount < 25) {
      const before = result.current.shown;
      await nextFrame();
      frameCount += 1;
      if (result.current.complete) break;
      const added = result.current.shown - before;
      // 每块 1ms：每帧放进去的块数不超过 8ms 预算。
      expect(added).toBeLessThanOrEqual(PROGRESSIVE_FRAME_BUDGET_MS);
      if (added > 0) await land(added);
    }
    expect(result.current.complete).toBe(true);
    expect(frameCount).toBeLessThanOrEqual(25);
  });

  it("keeps going when a batch never shows up in the DOM", async () => {
    const { result } = mount(10);
    await nextFrame();
    expect(result.current.shown).toBe(1);
    await nextFrame(PROGRESSIVE_STALL_MS);
    expect(result.current.shown).toBe(2);
  });

  it("completes only after the last batch has landed", async () => {
    const { result } = mount(2);
    await land(2);
    await nextFrame();
    expect(result.current).toEqual({ shown: 2, complete: false });
    await nextFrame();
    expect(result.current.complete).toBe(false);
    await land(1);
    await nextFrame();
    expect(result.current).toEqual({ shown: Number.POSITIVE_INFINITY, complete: true });
  });

  it("shows everything at once when disabled", () => {
    const { result } = mount(3, false);
    expect(result.current).toEqual({ shown: Number.POSITIVE_INFINITY, complete: true });
    expect(frames.size).toBe(0);
  });

  it("completes when the chunk container leaves the document", async () => {
    const { result } = mount(10);
    container.remove();
    await nextFrame();
    expect(result.current.complete).toBe(true);
  });

  it("cancels its pending frame on unmount", () => {
    const { unmount } = mount(10);
    expect(frames.size).toBe(1);
    unmount();
    expect(frames.size).toBe(0);
  });
});
