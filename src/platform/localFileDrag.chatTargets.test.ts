// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LOCAL_FILE_DROPZONE_ATTR,
  deliverPathsToChat,
  isOverChatDropzone,
  registerChatDropTarget,
  setChatDropActive,
} from "./localFileDrag";

function zone(): HTMLElement {
  const el = document.createElement("div");
  el.setAttribute(LOCAL_FILE_DROPZONE_ATTR, "");
  document.body.appendChild(el);
  return el;
}

function target(element?: HTMLElement) {
  return { onDrop: vi.fn(), setActive: vi.fn(), element };
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  cleanups.splice(0).forEach((fn) => fn());
  document.body.innerHTML = "";
});

describe("chat drop targets", () => {
  it("routes a drop on the editing bubble to the bubble, elsewhere to the composer", () => {
    const composerZone = zone();
    const bubbleZone = zone();
    const composer = target();
    const bubble = target(bubbleZone);
    cleanups.push(registerChatDropTarget(composer), registerChatDropTarget(bubble));

    document.elementFromPoint = vi.fn(() => bubbleZone);
    expect(isOverChatDropzone(1, 1)).toBe(true);
    setChatDropActive(true);
    expect(bubble.setActive).toHaveBeenLastCalledWith(true);
    deliverPathsToChat(["C:/a.txt"]);
    expect(bubble.onDrop).toHaveBeenCalledWith(["C:/a.txt"]);
    expect(composer.onDrop).not.toHaveBeenCalled();

    document.elementFromPoint = vi.fn(() => composerZone);
    expect(isOverChatDropzone(2, 2)).toBe(true);
    deliverPathsToChat(["C:/b.txt"]);
    expect(composer.onDrop).toHaveBeenCalledWith(["C:/b.txt"]);
  });

  it("sends position-less deliveries to the composer and falls back after the bubble leaves", () => {
    const composer = target();
    const bubble = target(zone());
    cleanups.push(registerChatDropTarget(composer));
    const unregisterBubble = registerChatDropTarget(bubble);

    deliverPathsToChat(["C:/menu.txt"]);
    expect(composer.onDrop).toHaveBeenCalledWith(["C:/menu.txt"]);

    unregisterBubble();
    document.elementFromPoint = vi.fn(() => zone());
    expect(isOverChatDropzone(1, 1)).toBe(true);
    deliverPathsToChat(["C:/c.txt"]);
    expect(composer.onDrop).toHaveBeenLastCalledWith(["C:/c.txt"]);
    expect(bubble.onDrop).not.toHaveBeenCalled();
  });
});
