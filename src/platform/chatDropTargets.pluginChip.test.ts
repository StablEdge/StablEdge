// @vitest-environment jsdom
/**
 * 插件包裹在底座里的命中规则：沿用分屏按栏命中，但只有声明了 `onDropPluginChip` 的目标接得住；
 * 专属区域（编辑态气泡）不接包裹时不能退回到本栏输入框。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearChatDropHover,
  deliverPluginChipToChatAt,
  hoverPluginChipTargetAt,
  LOCAL_FILE_DROPZONE_ATTR,
  registerChatDropTarget,
  resetChatDropCancel,
  type ChatDropTarget,
  type PluginChipDropRequest,
} from "./chatDropTargets";
import type { PluginChipRequest } from "../features/chat/plugin-chip-drag/pluginChipPort";

type Point = { x: number; y: number };

const SPLIT_X = 200;
const IN_A: Point = { x: 50, y: 60 };
const IN_B: Point = { x: 300, y: 60 };
const IN_BUBBLE: Point = { x: 40, y: 500 };
const OUTSIDE: Point = { x: -1, y: 60 };
const REQUEST: PluginChipDropRequest = { pluginId: "dev.demo", chipId: "card" };

function child(parent: HTMLElement, attr?: string): HTMLElement {
  const el = document.createElement("div");
  if (attr) el.setAttribute(attr, "");
  parent.appendChild(el);
  return el;
}

let regionA: HTMLElement;
let regionB: HTMLElement;
let bubble: HTMLElement;
const unregisters: Array<() => void> = [];
const originalElementFromPoint = document.elementFromPoint;

beforeEach(() => {
  regionA = child(document.body);
  regionB = child(document.body);
  const zoneA = child(regionA, LOCAL_FILE_DROPZONE_ATTR);
  const zoneB = child(regionB, LOCAL_FILE_DROPZONE_ATTR);
  bubble = child(regionA, LOCAL_FILE_DROPZONE_ATTR);
  const outside = child(document.body);
  document.elementFromPoint = vi.fn((x: number, y: number) => {
    if (x === OUTSIDE.x) return outside;
    if (y === IN_BUBBLE.y) return bubble;
    return x < SPLIT_X ? zoneA : zoneB;
  });
});

afterEach(() => {
  vi.useRealTimers();
  resetChatDropCancel();
  clearChatDropHover();
  unregisters.splice(0).forEach((fn) => fn());
  document.elementFromPoint = originalElementFromPoint;
  document.body.innerHTML = "";
});

function target(overrides: Partial<ChatDropTarget>): ChatDropTarget & {
  setActive: ReturnType<typeof vi.fn>;
} {
  const registered = {
    onDrop: vi.fn(),
    setActive: vi.fn(),
    ...overrides,
  } as ChatDropTarget & { setActive: ReturnType<typeof vi.fn> };
  unregisters.push(registerChatDropTarget(registered));
  return registered;
}

describe("插件包裹的命中", () => {
  it("命中接包裹的输入框：点亮并以松手坐标交付", () => {
    const onDropPluginChip = vi.fn(() => true);
    const pane = target({ region: regionA, onDropPluginChip });

    expect(hoverPluginChipTargetAt(IN_A.x, IN_A.y)).toBe(true);
    expect(pane.setActive).toHaveBeenLastCalledWith(true);
    expect(deliverPluginChipToChatAt(IN_A.x, IN_A.y, REQUEST)).toBe(true);
    expect(onDropPluginChip).toHaveBeenCalledWith(REQUEST, IN_A);
    expect(pane.setActive).toHaveBeenLastCalledWith(false);
  });

  it("没落在 dropzone 里：不点亮、不交付", () => {
    const onDropPluginChip = vi.fn(() => true);
    const pane = target({ region: regionA, onDropPluginChip });

    expect(hoverPluginChipTargetAt(OUTSIDE.x, OUTSIDE.y)).toBe(false);
    expect(pane.setActive).not.toHaveBeenCalledWith(true);
    expect(deliverPluginChipToChatAt(OUTSIDE.x, OUTSIDE.y, REQUEST)).toBe(false);
    expect(onDropPluginChip).not.toHaveBeenCalled();
  });

  it("分屏：两栏各自按指针命中，高亮随指针切换", () => {
    const dropA = vi.fn(() => true);
    const dropB = vi.fn(() => true);
    const paneA = target({ region: regionA, primary: true, onDropPluginChip: dropA });
    const paneB = target({ region: regionB, primary: false, onDropPluginChip: dropB });

    hoverPluginChipTargetAt(IN_A.x, IN_A.y);
    expect(paneA.setActive).toHaveBeenLastCalledWith(true);
    hoverPluginChipTargetAt(IN_B.x, IN_B.y);
    expect(paneA.setActive).toHaveBeenLastCalledWith(false);
    expect(paneB.setActive).toHaveBeenLastCalledWith(true);

    expect(deliverPluginChipToChatAt(IN_B.x, IN_B.y, REQUEST)).toBe(true);
    expect(dropB).toHaveBeenCalledTimes(1);
    expect(dropA).not.toHaveBeenCalled();
    expect(deliverPluginChipToChatAt(IN_A.x, IN_A.y, REQUEST)).toBe(true);
    expect(dropA).toHaveBeenCalledTimes(1);
  });

  it("不接包裹的目标视为没命中：编辑态气泡不退回到本栏输入框", () => {
    const onDropPluginChip = vi.fn(() => true);
    target({ region: regionA, onDropPluginChip });
    const editing = target({ element: bubble });

    expect(hoverPluginChipTargetAt(IN_BUBBLE.x, IN_BUBBLE.y)).toBe(false);
    expect(editing.setActive).not.toHaveBeenCalledWith(true);
    expect(deliverPluginChipToChatAt(IN_BUBBLE.x, IN_BUBBLE.y, REQUEST)).toBe(false);
    expect(onDropPluginChip).not.toHaveBeenCalled();
  });

  it("目标拒绝（同步返回 false）：交付结果为 false", () => {
    target({ region: regionA, onDropPluginChip: () => false });
    expect(deliverPluginChipToChatAt(IN_A.x, IN_A.y, REQUEST)).toBe(false);
  });

  it("clearChatDropHover 撤掉高亮", () => {
    const pane = target({ region: regionA, onDropPluginChip: () => true });
    hoverPluginChipTargetAt(IN_A.x, IN_A.y);
    clearChatDropHover();
    expect(pane.setActive).toHaveBeenLastCalledWith(false);
  });

  it("Esc 后主窗口收不到 pointerup（松在 iframe 上）：resetChatDropCancel 立即复位，下一次能命中", () => {
    vi.useFakeTimers();
    const onDropPluginChip = vi.fn(() => true);
    target({ region: regionA, onDropPluginChip });

    expect(hoverPluginChipTargetAt(IN_A.x, IN_A.y)).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    vi.runAllTimers();
    expect(hoverPluginChipTargetAt(IN_A.x, IN_A.y)).toBe(false);

    resetChatDropCancel();
    expect(hoverPluginChipTargetAt(IN_A.x, IN_A.y)).toBe(true);
    expect(deliverPluginChipToChatAt(IN_A.x, IN_A.y, REQUEST)).toBe(true);
    expect(onDropPluginChip).toHaveBeenCalledTimes(1);

    // 挂起的复位监听已摘掉：之后再来的 pointerup 不会把新一轮的取消提前清掉。
    hoverPluginChipTargetAt(IN_A.x, IN_A.y);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    window.dispatchEvent(new MouseEvent("pointerup"));
    vi.runAllTimers();
    expect(hoverPluginChipTargetAt(IN_A.x, IN_A.y)).toBe(true);
  });

  it("应用内拖拽照旧：Esc 之后等 pointerup 才复位", () => {
    vi.useFakeTimers();
    target({ region: regionA, onDropPluginChip: () => true });

    hoverPluginChipTargetAt(IN_A.x, IN_A.y);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    vi.runAllTimers();
    expect(hoverPluginChipTargetAt(IN_A.x, IN_A.y)).toBe(false);
    window.dispatchEvent(new MouseEvent("pointerup"));
    expect(hoverPluginChipTargetAt(IN_A.x, IN_A.y)).toBe(false);
    vi.runAllTimers();
    expect(hoverPluginChipTargetAt(IN_A.x, IN_A.y)).toBe(true);
  });

  it("与示例卡会话的 PluginChipRequest 同形（互相赋值）", () => {
    const fromPort: PluginChipRequest = {
      pluginId: "p",
      chipId: "c",
      overrides: { label: "l", ref: "r", text: "t", files: ["a"] },
    };
    const asDrop: PluginChipDropRequest = fromPort;
    const back: PluginChipRequest = asDrop;
    expect(back).toBe(fromPort);
  });
});
