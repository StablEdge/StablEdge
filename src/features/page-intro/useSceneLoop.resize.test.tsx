import { act, render } from "@testing-library/react";
import { useMemo, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAutomationScene, AUTOMATION_NODES } from "./scenes/automationScene";
import { createIssuesScene, ISSUE_POOL, ISSUE_STATES } from "./scenes/issuesScene";
import { createRemoteScene, REMOTE_CHANNELS } from "./scenes/remoteScene";
import { createAbilityScene } from "./scenes/abilityScene";
import { useSceneLoop, type IntroClock, type IntroScene, type SceneRefs } from "./useSceneLoop";

/** 记下每个被观察的元素和回调，测试里手动「改尺寸」后触发。 */
const observers: { cb: ResizeObserverCallback; targets: Element[] }[] = [];
class FakeResizeObserver {
  private entry: { cb: ResizeObserverCallback; targets: Element[] };
  constructor(cb: ResizeObserverCallback) {
    this.entry = { cb, targets: [] };
    observers.push(this.entry);
  }
  observe(target: Element) {
    this.entry.targets.push(target);
  }
  unobserve() {}
  disconnect() {
    this.entry.targets = [];
  }
}

const STAGE_TESTID = "intro-stage";
const INITIAL = { W: 1200, H: 800 } as const;
const RESIZED = { W: 900, H: 600 } as const;
const ORIGIN_TRANSFORM = /^translate\(0px,\s*0px\)/;

let stageSize: { W: number; H: number } = { ...INITIAL };

function setStageSize(W: number, H: number) {
  stageSize = { W, H };
}

function fireResize() {
  act(() => {
    for (const o of observers) {
      if (o.targets.length) o.cb([], {} as ResizeObserver);
    }
  });
}

function Harness<D>({ scene, animated }: { scene: IntroScene<D>; animated: boolean }) {
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const html = useRef<HTMLDivElement>(null);
  const aura = useRef<HTMLDivElement>(null);
  const refs = useMemo<SceneRefs>(() => ({ stage, canvas, html, aura }), []);
  const clock = useRef<IntroClock>({ leaveAt: null, mouse: null, onLeft: () => {} });
  useSceneLoop(refs, scene, clock, animated);
  return (
    <div ref={stage} data-testid={STAGE_TESTID}>
      <div ref={aura} />
      <canvas ref={canvas} />
      <div ref={html} data-testid="intro-html" />
    </div>
  );
}

beforeEach(() => {
  observers.length = 0;
  setStageSize(INITIAL.W, INITIAL.H);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.dataset.testid === STAGE_TESTID ? stageSize.W : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.dataset.testid === STAGE_TESTID ? stageSize.H : 0;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  // setup.ts 里的 rAF 桩被 unstubAllGlobals 一并撤掉了，这里补回来给后续用例。
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) =>
    setTimeout(() => cb(performance.now()), 0),
  );
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
});

function spyScene(withRelayout: boolean) {
  const mounts: { W: number; H: number }[] = [];
  const relayouts: { W: number; H: number }[] = [];
  const frames: { W: number; H: number; children: number }[] = [];
  const scene: IntroScene<{ box: HTMLDivElement }> = {
    leaveMs: 500,
    ctaAt: 0,
    settle: 1000,
    mount(ctx) {
      mounts.push({ W: ctx.W, H: ctx.H });
      const box = document.createElement("div");
      box.dataset.role = "node";
      ctx.html.appendChild(box);
      return { box };
    },
    relayout: withRelayout
      ? (ctx) => {
          relayouts.push({ W: ctx.W, H: ctx.H });
        }
      : undefined,
    frame(ctx) {
      frames.push({ W: ctx.W, H: ctx.H, children: ctx.html.childElementCount });
      ctx.data.box.style.transform = `translate(${ctx.W / 2}px,${ctx.H / 2}px)`;
    },
  };
  return { scene, mounts, relayouts, frames };
}

const nodeTransforms = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>("[data-role=node]")].map((n) => n.style.transform);

describe("useSceneLoop 舞台缩放", () => {
  it("有 relayout 的场景：缩放不重建 DOM，并且同步按新尺寸画一帧", () => {
    const spy = spyScene(true);
    const { getByTestId } = render(<Harness scene={spy.scene} animated />);
    const html = getByTestId("intro-html");
    expect(spy.mounts).toEqual([{ W: INITIAL.W, H: INITIAL.H }]);
    const before = html.firstElementChild;

    setStageSize(RESIZED.W, RESIZED.H);
    const framesBefore = spy.frames.length;
    fireResize();

    expect(spy.mounts).toHaveLength(1);
    expect(spy.relayouts).toEqual([{ W: RESIZED.W, H: RESIZED.H }]);
    expect(html.firstElementChild).toBe(before);
    // 不等下一个 rAF：回调里已经同步画好了这一帧
    expect(spy.frames.length).toBe(framesBefore + 1);
    expect(spy.frames.at(-1)).toMatchObject({ W: RESIZED.W, H: RESIZED.H });
    expect(nodeTransforms(html)).toEqual([`translate(${RESIZED.W / 2}px,${RESIZED.H / 2}px)`]);
  });

  it("没有 relayout 的场景退回 mount，mount 后同步画一帧，节点不停在原点", () => {
    const spy = spyScene(false);
    const { getByTestId } = render(<Harness scene={spy.scene} animated />);
    const html = getByTestId("intro-html");
    setStageSize(RESIZED.W, RESIZED.H);
    fireResize();
    expect(spy.mounts.at(-1)).toEqual({ W: RESIZED.W, H: RESIZED.H });
    expect(spy.frames.at(-1)).toMatchObject({ W: RESIZED.W, H: RESIZED.H });
    for (const tf of nodeTransforms(html)) expect(tf).not.toMatch(ORIGIN_TRANSFORM);
    expect(nodeTransforms(html)).toHaveLength(1);
  });

  it("缩放中某一帧宽或高为 0：不 mount、不重排、不画，保留上一版布局", () => {
    for (const withRelayout of [true, false]) {
      const spy = spyScene(withRelayout);
      const { getByTestId, unmount } = render(<Harness scene={spy.scene} animated={false} />);
      const html = getByTestId("intro-html");
      const transforms = nodeTransforms(html);
      const frames = spy.frames.length;
      for (const [W, H] of [
        [0, RESIZED.H],
        [RESIZED.W, 0],
        [0, 0],
      ]) {
        setStageSize(W, H);
        fireResize();
      }
      expect(spy.mounts).toHaveLength(1);
      expect(spy.relayouts).toHaveLength(0);
      expect(spy.frames.length).toBe(frames);
      expect(html.childElementCount).toBe(1);
      expect(nodeTransforms(html)).toEqual(transforms);
      unmount();
      setStageSize(INITIAL.W, INITIAL.H);
    }
  });

  it("首次挂载时还没排版（尺寸 0），拿到真实尺寸后按新 W/H 重排", () => {
    setStageSize(0, 0);
    const spy = spyScene(true);
    render(<Harness scene={spy.scene} animated={false} />);
    setStageSize(RESIZED.W, RESIZED.H);
    fireResize();
    expect(spy.relayouts).toEqual([{ W: RESIZED.W, H: RESIZED.H }]);
    expect(spy.frames.at(-1)).toMatchObject({ W: RESIZED.W, H: RESIZED.H });
  });

  it("静止画面（减少动态效果）缩放后也立即按新尺寸重画", () => {
    const spy = spyScene(true);
    render(<Harness scene={spy.scene} animated={false} />);
    setStageSize(RESIZED.W, RESIZED.H);
    fireResize();
    expect(spy.frames.at(-1)).toMatchObject({ W: RESIZED.W, H: RESIZED.H });
  });
});

const automationLabels = {
  nodes: Object.fromEntries(
    AUTOMATION_NODES.map((nd) => [nd.id, { title: `${nd.id}.title`, sub: `${nd.id}.sub` }]),
  ) as Parameters<typeof createAutomationScene>[0]["nodes"],
};

describe("各场景连续缩放", () => {
  it("自动化节点：连续缩放节点数不变、不回到原点，位置跟着新宽度走", () => {
    const scene = createAutomationScene(automationLabels);
    const { getByTestId } = render(<Harness scene={scene} animated={false} />);
    const html = getByTestId("intro-html");
    const countBoxes = () => html.querySelectorAll(":scope > div.rounded-2xl").length;
    const transforms = () =>
      [...html.querySelectorAll<HTMLElement>(":scope > div.rounded-2xl")].map(
        (n) => n.style.transform,
      );
    expect(countBoxes()).toBe(AUTOMATION_NODES.length);
    const childCount = html.childElementCount;
    const first = transforms();

    for (let i = 1; i <= 8; i++) {
      setStageSize(INITIAL.W - i * 40, INITIAL.H - i * 20);
      fireResize();
      expect(html.childElementCount).toBe(childCount);
      expect(countBoxes()).toBe(AUTOMATION_NODES.length);
      for (const tf of transforms()) expect(tf).not.toMatch(ORIGIN_TRANSFORM);
    }
    expect(transforms()).not.toEqual(first);
    // 最左节点 x = W * 0.12
    expect(transforms()[0]).toMatch(new RegExp(`^translate\\(${(INITIAL.W - 320) * 0.12}px,`));
  });

  it("待办清单：连续缩放行数不变，面板跟着新宽度靠右", () => {
    const scene = createIssuesScene({
      stats: ["a", "b", "c"],
      states: Object.fromEntries(ISSUE_STATES.map((s) => [s, s])) as Record<
        (typeof ISSUE_STATES)[number],
        string
      >,
      sources: Object.fromEntries(ISSUE_POOL.map(([, s]) => [s, s])) as never,
      titles: Object.fromEntries(ISSUE_POOL.map(([k]) => [k, k])) as never,
      when: {
        justNow: "j",
        min3: "3",
        min10: "10",
        min25: "25",
        hour1: "1h",
        yesterday: "y",
      },
    });
    const { getByTestId } = render(<Harness scene={scene} animated={false} />);
    const html = getByTestId("intro-html");
    const panel = html.firstElementChild as HTMLElement;
    const rows = () => panel.querySelectorAll(":scope > div:last-child > div").length;
    const rowCount = rows();
    expect(rowCount).toBeGreaterThan(0);
    for (let i = 1; i <= 5; i++) {
      setStageSize(INITIAL.W - i * 50, INITIAL.H);
      fireResize();
      expect(html.childElementCount).toBe(1);
      expect(html.firstElementChild).toBe(panel);
      expect(rows()).toBe(rowCount);
    }
    const W = INITIAL.W - 250;
    const pw = Math.min(480, Math.max(300, W * 0.42));
    expect(panel.style.left).toBe(`${W - pw - W * 0.05}px`);
  });

  it("远端控制和能力页：连续缩放不重建、不堆积 DOM", () => {
    const remote = createRemoteScene({
      phone: "phone",
      computer: "pc",
      channels: REMOTE_CHANNELS.map((c) => c.id),
    });
    const ability = createAbilityScene({
      kicker: "k",
      lead: "l",
      enabled: "on",
      wheel: [
        { cat: "skill", text: "a" },
        { cat: "mcp", text: "b" },
      ],
      cats: [
        { cat: "skill", text: "skill" },
        { cat: "mcp", text: "mcp" },
      ],
    });
    for (const scene of [remote, ability] as IntroScene<unknown>[]) {
      const { getByTestId, unmount } = render(<Harness scene={scene} animated={false} />);
      const html = getByTestId("intro-html");
      const firstChild = html.firstElementChild;
      const count = html.querySelectorAll("*").length;
      for (let i = 1; i <= 5; i++) {
        setStageSize(INITIAL.W - i * 30, INITIAL.H - i * 30);
        fireResize();
        expect(html.firstElementChild).toBe(firstChild);
        expect(html.querySelectorAll("*").length).toBe(count);
      }
      unmount();
      setStageSize(INITIAL.W, INITIAL.H);
    }
  });
});
