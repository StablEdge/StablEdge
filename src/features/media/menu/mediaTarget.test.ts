// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { THREAD_VIEW_ID_ATTR } from "../../chat/composerInsert";
import { isMediaElement, mediaDataAttrs, mediaTargetOfElement } from "./mediaTarget";

function host(attrs: Record<string, string>, inner = ""): HTMLElement {
  const thread = document.createElement("div");
  thread.setAttribute(THREAD_VIEW_ID_ATTR, "thread-1");
  const element = document.createElement("span");
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
  element.innerHTML = inner;
  thread.appendChild(element);
  return element;
}

describe("mediaTarget", () => {
  it("writes paths or blob URLs but never data URLs into attributes", () => {
    expect(mediaDataAttrs({ kind: "image", name: "a.png", path: "D:/a.png" })).toEqual({
      "data-media-kind": "image",
      "data-media-name": "a.png",
      "data-media-path": "D:/a.png",
    });
    expect(mediaDataAttrs({ kind: "image", name: "x", src: "blob:1" })).toHaveProperty(
      "data-media-src",
      "blob:1",
    );
    expect(
      mediaDataAttrs({ kind: "image", name: "x", src: "data:image/png;base64,AA" }),
    ).not.toHaveProperty("data-media-src");
  });

  it("reads a path target with its thread", () => {
    const element = host(mediaDataAttrs({ kind: "video", name: "v.mp4", path: "D:/v.mp4" }));
    expect(isMediaElement(element)).toBe(true);
    const target = mediaTargetOfElement(element);
    expect(target?.threadId).toBe("thread-1");
    expect(target?.item).toMatchObject({ kind: "video", name: "v.mp4", path: "D:/v.mp4" });
  });

  it("falls back to the inner image src for inline images", () => {
    const element = host(
      mediaDataAttrs({ kind: "image", name: "", src: "data:image/png;base64,AA" }),
      '<img src="data:image/png;base64,AA">',
    );
    const inner = element.querySelector("img");
    const target = mediaTargetOfElement(inner);
    expect(target?.item).toMatchObject({ src: "data:image/png;base64,AA", name: "image" });
  });

  it("ignores ordinary elements", () => {
    const plain = document.createElement("div");
    expect(isMediaElement(plain)).toBe(false);
    expect(mediaTargetOfElement(plain)).toBeNull();
    expect(mediaTargetOfElement(host({ "data-media-kind": "audio" }))).toBeNull();
  });
});
