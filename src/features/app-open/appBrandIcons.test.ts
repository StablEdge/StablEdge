import { describe, expect, it } from "vitest";
import {
  BROWSER_BRAND_SLUG,
  EDITOR_BRAND_SLUG,
  brandIconSrc,
  browserBrandIconHtml,
  editorBrandIconHtml,
  editorBrandIconSrc,
} from "./appBrandIcons";

describe("内置品牌图标", () => {
  it("编辑器与浏览器都映射到 simple-icons 图标，并内联成 svg", () => {
    expect(EDITOR_BRAND_SLUG.vscode).toBe("visualstudiocode");
    expect(BROWSER_BRAND_SLUG.chrome).toBe("googlechrome");
    expect(editorBrandIconHtml("vscode")).toContain("<svg");
    expect(browserBrandIconHtml("msedge")).toContain("<svg");
  });

  it("图标用 currentColor，跟随菜单主题而不是写死颜色", () => {
    const html = editorBrandIconHtml("cursor") ?? "";
    expect(html).toContain('fill="currentColor"');
  });

  it("没有品牌 svg 的应用回退到官网 favicon（PNG）或空", () => {
    // WPS 只有官网 favicon，走图片通道。
    expect(editorBrandIconHtml("wps")).toBeNull();
    expect(editorBrandIconSrc("wps")).toContain(".png");
    // 未知编辑器两边都取不到，调用方回退宿主图标 / 线框图标。
    expect(editorBrandIconHtml("unknown-editor")).toBeNull();
    expect(brandIconSrc("unknown-editor")).toBeNull();
  });
});
