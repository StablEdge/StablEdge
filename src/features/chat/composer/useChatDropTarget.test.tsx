/**
 * 原生拖入（从资源管理器拖进来）在分屏下的落点：tauri://drag-* 带的坐标按栏重新命中，
 * 高亮跟着指针走，只有指针所在的那一栏接 drop。用模拟坐标的事件驱动，登记表用真实实现。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TAURI_EVENT } from "../../../platform/events";
import { FS_DROPZONE_ATTR } from "../../../platform/chatDropTargets";
import { useChatDropTarget } from "./useChatDropTarget";

type Point = { x: number; y: number };
type TauriDrag = { payload?: { paths?: string[]; position?: Point } };
type DragHandler = (event: TauriDrag) => void;
type PaneSpec = { region: HTMLElement; primary: boolean; active?: boolean };

const listeners = vi.hoisted(() => new Map<string, DragHandler[]>());
vi.mock("../../../platform/listen", () => ({
  listenTauriEvent: vi.fn(async (name: string, handler: DragHandler) => {
    listeners.set(name, [...(listeners.get(name) ?? []), handler]);
    return () =>
      listeners.set(
        name,
        (listeners.get(name) ?? []).filter((fn) => fn !== handler),
      );
  }),
}));

const SPLIT_X = 200;
const IN_A: Point = { x: 50, y: 60 };
const IN_B: Point = { x: 300, y: 60 };
const SIDEBAR: Point = { x: -1, y: 60 };
const FILE_PANEL: Point = { x: -2, y: 60 };
const PATHS = ["D:/Downloads/spec.pdf"];

function child(parent: HTMLElement, attr?: string): HTMLElement {
  const el = document.createElement("div");
  if (attr) el.setAttribute(attr, "");
  parent.appendChild(el);
  return el;
}

let regionA: HTMLElement;
let regionB: HTMLElement;
const originalElementFromPoint = document.elementFromPoint;

beforeEach(() => {
  listeners.clear();
  regionA = child(document.body);
  regionB = child(document.body);
  const inA = child(regionA);
  const inB = child(regionB);
  const sidebar = child(document.body);
  const filePanel = child(child(document.body, FS_DROPZONE_ATTR));
  document.elementFromPoint = vi.fn((x: number) => {
    if (x === SIDEBAR.x) return sidebar;
    if (x === FILE_PANEL.x) return filePanel;
    return x < SPLIT_X ? inA : inB;
  });
});

afterEach(() => {
  document.elementFromPoint = originalElementFromPoint;
  document.body.innerHTML = "";
});

function paneOptions({ region, primary, active = true }: PaneSpec) {
  return {
    active,
    regionRef: { current: region },
    primary,
    onFiles: vi.fn(),
    onReferences: vi.fn(),
  };
}

/** 两栏；第二栏不传就是后台标签（不登记），即单栏。 */
function renderPanes(first: PaneSpec, second?: PaneSpec) {
  const options = [
    paneOptions(first),
    paneOptions(second ?? { region: regionB, primary: false, active: false }),
  ];
  const hook = renderHook(() => [useChatDropTarget(options[0]), useChatDropTarget(options[1])]);
  return { hook, options };
}

async function subscribed(count: number) {
  await waitFor(() => expect(listeners.get(TAURI_EVENT.DRAG_DROP)?.length).toBe(count));
}

function fire(name: string, position?: Point) {
  act(() => {
    listeners.get(name)?.forEach((fn) => fn({ payload: { paths: PATHS, position } }));
  });
}

describe("原生拖入：分屏按坐标决定落点", () => {
  it("从 A 拖进来、经过 A、移到 B 松手：落在 B，A 的高亮清掉", async () => {
    const { hook, options } = renderPanes(
      { region: regionA, primary: true },
      { region: regionB, primary: false },
    );
    await subscribed(2);

    fire(TAURI_EVENT.DRAG_ENTER, IN_A);
    expect(hook.result.current.map((pane) => pane.isDragOver)).toEqual([true, false]);
    fire(TAURI_EVENT.DRAG_OVER, IN_B);
    expect(hook.result.current.map((pane) => pane.isDragOver)).toEqual([false, true]);
    fire(TAURI_EVENT.DRAG_DROP, IN_B);

    expect(options[1].onFiles).toHaveBeenCalledWith(PATHS, IN_B);
    expect(options[0].onFiles).not.toHaveBeenCalled();
    expect(hook.result.current.map((pane) => pane.isDragOver)).toEqual([false, false]);
  });

  it("落在文件面板等自接区域：两栏都不高亮、都不接", async () => {
    const { hook, options } = renderPanes(
      { region: regionA, primary: true },
      { region: regionB, primary: false },
    );
    await subscribed(2);

    fire(TAURI_EVENT.DRAG_OVER, FILE_PANEL);
    expect(hook.result.current.map((pane) => pane.isDragOver)).toEqual([false, false]);
    fire(TAURI_EVENT.DRAG_DROP, FILE_PANEL);
    options.forEach((option) => expect(option.onFiles).not.toHaveBeenCalled());
  });

  it("离开窗口清空高亮", async () => {
    const { hook } = renderPanes(
      { region: regionA, primary: false },
      { region: regionB, primary: true },
    );
    await subscribed(2);

    fire(TAURI_EVENT.DRAG_ENTER, IN_A);
    expect(hook.result.current[0].isDragOver).toBe(true);
    fire(TAURI_EVENT.DRAG_LEAVE);
    expect(hook.result.current.map((pane) => pane.isDragOver)).toEqual([false, false]);
  });

  it("落在各栏之外（侧栏）交给聚焦栏", async () => {
    const { options } = renderPanes(
      { region: regionA, primary: false },
      { region: regionB, primary: true },
    );
    await subscribed(2);

    fire(TAURI_EVENT.DRAG_DROP, SIDEBAR);
    expect(options[1].onFiles).toHaveBeenCalledWith(PATHS, SIDEBAR);
    expect(options[0].onFiles).not.toHaveBeenCalled();
  });

  it("单栏行为不变：栏内栏外松手都落进这一栏", async () => {
    const { hook, options } = renderPanes({ region: regionA, primary: true });
    await subscribed(1);

    fire(TAURI_EVENT.DRAG_ENTER, IN_A);
    expect(hook.result.current[0].isDragOver).toBe(true);
    fire(TAURI_EVENT.DRAG_DROP, IN_A);
    fire(TAURI_EVENT.DRAG_DROP, SIDEBAR);
    expect(options[0].onFiles).toHaveBeenCalledTimes(2);
  });
});
