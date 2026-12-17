// @vitest-environment jsdom
/**
 * 草稿输入框登记的订阅：登记 / 注销时通知（输入框焦点恢复据此增减监听），只列出挂着的节点。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  allDraftComposerRoots,
  draftComposerRoot,
  registerDraftComposer,
  subscribeDraftComposers,
} from "./pluginChipDraftRoots";

const cleanups: Array<() => void> = [];

function attached(): HTMLDivElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  return el;
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  document.body.innerHTML = "";
});

describe("subscribeDraftComposers", () => {
  it("登记、注销各通知一次，重复注销不再通知", () => {
    const listener = vi.fn();
    cleanups.push(subscribeDraftComposers(listener));
    const el = attached();
    const unregister = registerDraftComposer(() => el, true);
    expect(listener).toHaveBeenCalledTimes(1);
    unregister();
    unregister();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("取消订阅后不再通知", () => {
    const listener = vi.fn();
    const off = subscribeDraftComposers(listener);
    off();
    const el = attached();
    cleanups.push(registerDraftComposer(() => el, true));
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("allDraftComposerRoots", () => {
  it("列出全部挂着的草稿输入框，跳过没挂载的", () => {
    const primary = attached();
    const other = attached();
    const detached = document.createElement("div");
    cleanups.push(registerDraftComposer(() => primary, true));
    cleanups.push(registerDraftComposer(() => other, false));
    cleanups.push(registerDraftComposer(() => detached, false));
    cleanups.push(registerDraftComposer(() => null, false));
    const roots = allDraftComposerRoots();
    expect(roots).toHaveLength(2);
    expect(roots[0]).toBe(primary);
    expect(roots[1]).toBe(other);
    expect(draftComposerRoot()).toBe(primary);
  });
});
