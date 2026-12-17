// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PERSIST_KEY } from "../../../platform/storage";
import { TASK_BUILDER_FLOATING } from "../constants";

vi.mock("../../../platform/invoke", () => ({ invokeCmd: vi.fn() }));

import { TASK_BUILDER_FLOATING_DEFAULT_SIZE } from "./taskBuilderFloating";
import { useTaskBuilderStore } from "./taskBuilderStore";

const KEY = PERSIST_KEY.TASK_BUILDER_PREFERENCES_V1;
const original = { width: window.innerWidth, height: window.innerHeight };

function setViewport(width: number, height: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
}

function writePersisted(state: Record<string, unknown>) {
  localStorage.setItem(KEY, JSON.stringify({ state, version: 0 }));
}

function readPersisted(): Record<string, unknown> {
  const raw = localStorage.getItem(KEY);
  return raw ? (JSON.parse(raw) as { state: Record<string, unknown> }).state : {};
}

describe("taskBuilderStore 浮窗几何持久化", () => {
  beforeEach(() => {
    localStorage.clear();
    setViewport(1440, 900);
  });

  afterEach(() => {
    setViewport(original.width, original.height);
  });

  it("位置与尺寸写入持久化，重新读回后恢复", async () => {
    await useTaskBuilderStore.persist.rehydrate();
    useTaskBuilderStore.getState().setFloatingPosition({ x: 300, y: 120 });
    useTaskBuilderStore.getState().setFloatingSize({ width: 520, height: 600 });
    expect(readPersisted()).toMatchObject({
      floatingPosition: { x: 300, y: 120 },
      floatingSize: { width: 520, height: 600 },
    });

    // 模拟重启：内存回到初始值（persist 每次 set 都会回写），再把重启前落盘的那份放回去读。
    const saved = localStorage.getItem(KEY);
    useTaskBuilderStore.setState({
      floatingPosition: null,
      floatingSize: { ...TASK_BUILDER_FLOATING_DEFAULT_SIZE },
    });
    localStorage.setItem(KEY, saved ?? "");
    await useTaskBuilderStore.persist.rehydrate();
    const state = useTaskBuilderStore.getState();
    expect(state.floatingPosition).toEqual({ x: 300, y: 120 });
    expect(state.floatingSize).toEqual({ width: 520, height: 600 });
  });

  it("读回时位置超出当前视口：夹回视口内并让出标题栏", async () => {
    writePersisted({
      panelMode: "floating",
      floatingPosition: { x: 2400, y: 4 },
      floatingSize: { width: 480, height: 500 },
    });
    setViewport(1024, 700);
    await useTaskBuilderStore.persist.rehydrate();
    const state = useTaskBuilderStore.getState();
    expect(state.panelMode).toBe("floating");
    expect(state.floatingPosition).toEqual({
      x: 1024 - 480,
      y: TASK_BUILDER_FLOATING.titlebarInset,
    });
    expect(state.floatingSize).toEqual({ width: 480, height: 500 });
  });

  it("读回时几何是坏值：回到默认（位置 null 交给显示时取右上默认位）", async () => {
    writePersisted({ floatingPosition: "oops", floatingSize: { width: "big" } });
    await useTaskBuilderStore.persist.rehydrate();
    const state = useTaskBuilderStore.getState();
    expect(state.floatingPosition).toBeNull();
    expect(state.floatingSize).toEqual(TASK_BUILDER_FLOATING_DEFAULT_SIZE);
  });
});
