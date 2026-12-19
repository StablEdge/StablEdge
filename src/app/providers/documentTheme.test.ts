// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BACKDROP_STYLE_ATTR } from "../../shared/theme/backdropStyle";
import { applyBackdropStyle, applyDocumentTheme } from "./documentTheme";

const indexCss = readFileSync(join(__dirname, "../../index.css"), "utf8");

describe("documentTheme", () => {
  it("明暗写 class 与 data-theme", () => {
    const root = document.createElement("html");
    applyDocumentTheme(true, root);
    expect(root.classList.contains("dark")).toBe(true);
    expect(root.dataset.theme).toBe("dark");
    // mac 分支（§22 M1）：color-scheme 跟 App 明暗，系统色不再跟着系统走。
    expect(root.style.colorScheme).toBe("dark");
    applyDocumentTheme(false, root);
    expect(root.style.colorScheme).toBe("light");
    expect(root.classList.contains("dark")).toBe(false);
    expect(root.classList.contains("light")).toBe(true);
  });

  it("Windows 上也写 data-backdrop-style（不再只限 macOS）", () => {
    const root = document.createElement("html");
    applyBackdropStyle("clear", root);
    expect(root.getAttribute(BACKDROP_STYLE_ATTR)).toBe("clear");
    applyBackdropStyle("solid", root);
    expect(root.getAttribute(BACKDROP_STYLE_ATTR)).toBe("solid");
  });

  it("岛形态不受档位影响：每条档位规则都排除 data-app-form=island", () => {
    const selectors = indexCss.match(/:root\[data-backdrop-style="[a-z]+"\][^{]*/g) ?? [];
    // glass 是 macOS 分支补的档位（Windows 上 resolveBackdropStyle 会回落默认，规则不会命中）。
    expect(selectors.map((s) => s.match(/"([a-z]+)"/)?.[1])).toEqual(["clear", "glass", "solid"]);
    for (const selector of selectors) {
      expect(selector).toContain(':not([data-app-form="island"])');
    }
  });

  it("纯色档不被实色兜底规则覆盖成另一套（排除 style_solid）", () => {
    const fallback = indexCss.match(/:root\[data-native-backdrop="none"\][^{]*/g) ?? [];
    expect(fallback.length).toBe(1);
    expect(fallback[0]).toContain('[data-native-backdrop-reason="style_solid"]');
  });
});
