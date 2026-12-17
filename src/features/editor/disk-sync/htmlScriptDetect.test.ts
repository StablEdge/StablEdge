import { describe, expect, it } from "vitest";
import { detectHtmlScriptNeed, HTML_SCRIPT_NEED, htmlNeedsScriptRuntime } from "./htmlScriptDetect";

describe("detectHtmlScriptNeed", () => {
  it("没有脚本", () => {
    expect(detectHtmlScriptNeed("<p>hi</p><link rel=stylesheet href=a.css>")).toBe(
      HTML_SCRIPT_NEED.NONE,
    );
    expect(htmlNeedsScriptRuntime('<a href="https://threejs.org">x</a>')).toBe(false);
  });

  it("内联脚本、本地 src、type=module 都算脚本", () => {
    for (const html of [
      "<script>1</script>",
      '<SCRIPT src="js/app.js"></SCRIPT>',
      '<script type="module">import * as T from "./three.module.js";</script>',
    ]) {
      expect(detectHtmlScriptNeed(html), html).toBe(HTML_SCRIPT_NEED.SCRIPT);
    }
  });

  it("从 CDN 引库算外部库（https / 协议相对 / modulepreload）", () => {
    for (const html of [
      '<script src="https://unpkg.com/three@0.160.0/build/three.min.js"></script>',
      "<script defer src=//cdn.jsdelivr.net/npm/three></script>",
      '<link rel="modulepreload" href="https://esm.sh/three">',
    ]) {
      expect(detectHtmlScriptNeed(html), html).toBe(HTML_SCRIPT_NEED.EXTERNAL_LIBRARY);
      expect(htmlNeedsScriptRuntime(html)).toBe(true);
    }
  });
});
