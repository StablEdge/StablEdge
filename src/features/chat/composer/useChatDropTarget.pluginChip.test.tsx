/**
 * 输入框 hook 的插件包裹落点：给了 `onPluginChip` 才接包裹，回调换身份不重登记，
 * 没给（编辑态气泡、排队编辑框）时包裹拖到这里算没命中。
 */
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deliverPluginChipToChatAt,
  LOCAL_FILE_DROPZONE_ATTR,
  type PluginChipDropRequest,
} from "../../../platform/chatDropTargets";
import { useChatDropTarget } from "./useChatDropTarget";

vi.mock("../../../platform/listen", () => ({
  listenTauriEvent: vi.fn(async () => () => {}),
}));

const POINT = { x: 10, y: 10 };
const REQUEST: PluginChipDropRequest = { pluginId: "dev.demo", chipId: "card" };
const originalElementFromPoint = document.elementFromPoint;

let region: HTMLElement;

beforeEach(() => {
  region = document.createElement("div");
  const zone = document.createElement("div");
  zone.setAttribute(LOCAL_FILE_DROPZONE_ATTR, "");
  region.appendChild(zone);
  document.body.appendChild(region);
  document.elementFromPoint = vi.fn(() => zone);
});

afterEach(() => {
  document.elementFromPoint = originalElementFromPoint;
  document.body.innerHTML = "";
});

function options(onPluginChip?: (request: PluginChipDropRequest, point: unknown) => boolean) {
  return {
    active: true,
    regionRef: { current: region },
    primary: true,
    onFiles: vi.fn(),
    onReferences: vi.fn(),
    onPluginChip,
  };
}

describe("useChatDropTarget：插件包裹", () => {
  it("给了 onPluginChip：松手交给最新的回调，带上坐标", () => {
    const first = vi.fn(() => true);
    const latest = vi.fn(() => true);
    const hook = renderHook((props) => useChatDropTarget(props), {
      initialProps: options(first),
    });
    hook.rerender(options(latest));

    expect(deliverPluginChipToChatAt(POINT.x, POINT.y, REQUEST)).toBe(true);
    expect(latest).toHaveBeenCalledWith(REQUEST, POINT);
    expect(first).not.toHaveBeenCalled();
    hook.unmount();
  });

  it("没给 onPluginChip：包裹算没命中", () => {
    const hook = renderHook(() => useChatDropTarget(options()));
    expect(deliverPluginChipToChatAt(POINT.x, POINT.y, REQUEST)).toBe(false);
    hook.unmount();
  });

  it("回调同步返回 false：交付结果为 false", () => {
    const hook = renderHook(() => useChatDropTarget(options(() => false)));
    expect(deliverPluginChipToChatAt(POINT.x, POINT.y, REQUEST)).toBe(false);
    hook.unmount();
  });
});
