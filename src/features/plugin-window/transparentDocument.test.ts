// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { PLUGIN_WINDOW_CHROME } from "./constants";
import { isTransparentFramelessWindow } from "./pluginWindowCapabilities";
import {
  applyTransparentDocument,
  PLUGIN_WINDOW_TRANSPARENT_ATTR,
  ROOT_ELEMENT_ID,
  transparentFrameStyle,
} from "./transparentDocument";

afterEach(() => {
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("style");
  document.body.removeAttribute("style");
});

describe("isTransparentFramelessWindow", () => {
  it("is true only for a granted transparent frameless window", () => {
    const frameless = PLUGIN_WINDOW_CHROME.FRAMELESS;
    expect(isTransparentFramelessWindow({ chrome: frameless, transparent: true })).toBe(true);
    expect(isTransparentFramelessWindow({ chrome: frameless, transparent: false })).toBe(false);
    expect(
      isTransparentFramelessWindow({ chrome: PLUGIN_WINDOW_CHROME.APP, transparent: true }),
    ).toBe(false);
    expect(
      isTransparentFramelessWindow({ chrome: PLUGIN_WINDOW_CHROME.SYSTEM, transparent: true }),
    ).toBe(false);
  });
});

describe("applyTransparentDocument", () => {
  it("pins html, body and #root transparent with the default color-scheme, then restores", () => {
    const root = document.createElement("div");
    root.id = ROOT_ELEMENT_ID;
    root.style.background = "red";
    document.body.appendChild(root);
    document.documentElement.style.colorScheme = "dark";

    const restore = applyTransparentDocument(document);
    expect(document.documentElement.getAttribute(PLUGIN_WINDOW_TRANSPARENT_ATTR)).toBe("true");
    for (const element of [document.documentElement, document.body, root]) {
      expect(element.style.background).toBe("transparent");
      expect(element.style.colorScheme).toBe("normal");
    }

    restore();
    expect(document.documentElement.hasAttribute(PLUGIN_WINDOW_TRANSPARENT_ATTR)).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(root.style.background).toBe("red");
    expect(document.body.style.background).toBe("");
  });

  it("works without a #root element", () => {
    const restore = applyTransparentDocument(document);
    expect(document.body.style.background).toBe("transparent");
    restore();
  });
});

describe("transparentFrameStyle", () => {
  it("matches the plugin default color-scheme until the bridge is ready", () => {
    expect(transparentFrameStyle(true, false)).toEqual({
      background: "transparent",
      colorScheme: "normal",
    });
    expect(transparentFrameStyle(true, true).colorScheme).toBe("dark");
    expect(transparentFrameStyle(false, true).colorScheme).toBe("light");
  });
});
