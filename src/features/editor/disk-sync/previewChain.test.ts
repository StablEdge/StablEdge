import { afterEach, describe, expect, it, vi } from "vitest";

const workspaceRoot = vi.hoisted(() => ({ value: null as string | null }));
vi.mock("../../../stores/workspacePath", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../stores/workspacePath")>()),
  currentWorkspaceRoot: () => workspaceRoot.value,
}));

import {
  chainFileKind,
  collectPreviewChain,
  isExcludedChainPath,
  isWithinPreviewRoot,
  parseChainRefs,
  previewRootFor,
  type ChainTextReader,
} from "./previewChain";
import { PREVIEW_CHAIN_MAX_DEPTH, PREVIEW_CHAIN_MAX_FILES } from "./constants";

const PAGE = "D:/ws/site/index.html";

/** 内存里的文件表：路径 → 正文；没登记的读不到。 */
function reader(files: Record<string, string>): ChainTextReader {
  return async (path) => files[path.replace(/\\/g, "/")] ?? null;
}

describe("parseChainRefs", () => {
  it("html：script src、内联模块 import、会加载的 link、iframe；a href 与 icon 不算", () => {
    const html =
      '<script type="module" src="./main.js"></script>' +
      '<script type="module">import { x } from "./inline.js";</script>' +
      '<link rel="stylesheet" href="css/app.css"><link rel="modulepreload" href="./pre.js">' +
      '<link rel="icon" href="favicon.ico"><link rel="canonical" href="other.html">' +
      '<iframe src="frame.html"></iframe><a href="about.html">关于</a>';
    expect(parseChainRefs(html, PAGE)).toEqual([
      "D:/ws/site/main.js",
      "D:/ws/site/inline.js",
      "D:/ws/site/css/app.css",
      "D:/ws/site/pre.js",
      "D:/ws/site/frame.html",
    ]);
  });

  it("js：静态 import / export from / 副作用 import / 动态 import / new URL(import.meta.url)", () => {
    const js = [
      'import { a } from "./a.js";',
      "export * from '../shared/b.mjs';",
      'import "./side.js";',
      'const m = await import("./lazy.js");',
      'const w = new URL("./worker.js", import.meta.url);',
      'const tex = new URL("./tex.png", import.meta.url);',
      'import * as THREE from "three";',
      'import { OrbitControls } from "https://cdn.example.com/three/OrbitControls.js";',
    ].join("\n");
    expect(parseChainRefs(js, "D:/ws/site/js/main.js")).toEqual([
      "D:/ws/site/js/a.js",
      "D:/ws/site/shared/b.mjs",
      "D:/ws/site/js/side.js",
      "D:/ws/site/js/lazy.js",
      "D:/ws/site/js/worker.js",
    ]);
  });

  it("css：@import 两种写法；url() 贴图不算", () => {
    const css = '@import "base.css";\n@import url(./theme/dark.css);\nbody{background:url(bg.png)}';
    expect(parseChainRefs(css, "D:/ws/site/app.css")).toEqual([
      "D:/ws/site/base.css",
      "D:/ws/site/theme/dark.css",
    ]);
  });

  it("排除 node_modules / .git，外链与站点根路径不追", () => {
    const html =
      '<script src="node_modules/three/build/three.module.js"></script>' +
      '<script src=".git/hooks/x.js"></script>' +
      '<script src="https://unpkg.com/three"></script><script src="/abs.js"></script>';
    expect(parseChainRefs(html, PAGE)).toEqual([]);
    expect(isExcludedChainPath("D:/ws/node_modules/a.js")).toBe(true);
    expect(isExcludedChainPath("D:/ws/NODE_MODULES_x/a.js")).toBe(false);
  });

  it("只认 html / css / js", () => {
    expect(chainFileKind("a.HTM")).toBe("html");
    expect(chainFileKind("a.mjs")).toBe("js");
    expect(chainFileKind("a.glb")).toBeNull();
    expect(chainFileKind("a.png")).toBeNull();
  });
});

afterEach(() => {
  workspaceRoot.value = null;
});

describe("预览根前缀过滤", () => {
  it("../../../.. 越界的引用被丢弃，根内的引用保留", () => {
    const html =
      '<script src="../../../../Windows/x/evil.js"></script>' +
      '<script type="module">import "../../../../outside.js";</script>' +
      '<script src="./js/main.js"></script><link rel="stylesheet" href="../shared/a.css">';
    expect(parseChainRefs(html, PAGE, "D:/ws")).toEqual([
      "D:/ws/site/js/main.js",
      "D:/ws/shared/a.css",
    ]);
    // 根就是页面所在目录时，../shared 也越界。
    expect(parseChainRefs(html, PAGE, "D:/ws/site")).toEqual(["D:/ws/site/js/main.js"]);
  });

  it("比较前规范化：盘符大小写、分隔符、尾部斜杠；同名前缀目录不算根内", () => {
    expect(isWithinPreviewRoot("d:\\WS\\site\\a.js", "D:/ws/")).toBe(true);
    expect(isWithinPreviewRoot("D:/ws", "d:\\ws")).toBe(true);
    expect(isWithinPreviewRoot("D:/ws-other/a.js", "D:/ws")).toBe(false);
    expect(isWithinPreviewRoot("E:/ws/a.js", "D:/ws")).toBe(false);
  });

  it("预览根：页面在工作区内取工作区根，否则取页面所在目录", () => {
    expect(previewRootFor(PAGE)).toBe("D:/ws/site");
    workspaceRoot.value = "d:\\WS";
    expect(previewRootFor(PAGE)).toBe("d:\\WS");
    expect(previewRootFor("E:/other/index.html")).toBe("E:/other");
  });

  it("collectPreviewChain 整条链都按页面的预览根过滤，深层模块也逃不出去", async () => {
    workspaceRoot.value = "D:\\ws";
    const read = vi.fn(
      reader({
        [PAGE]: '<script type="module" src="main.js"></script>',
        "D:/ws/site/main.js": 'import "../lib/util.js";',
        "D:/ws/lib/util.js": 'import "../../../secret/x.js"; import "./ok.js";',
        "D:/ws/lib/ok.js": "",
      }),
    );
    const chain = await collectPreviewChain(PAGE, read);
    expect(chain.files).toEqual(["D:/ws/site/main.js", "D:/ws/lib/util.js", "D:/ws/lib/ok.js"]);
    expect(read.mock.calls.map(([path]) => path)).not.toContain("D:/secret/x.js");
  });
});

describe("collectPreviewChain", () => {
  it("多层 import 与 css @import 都收进来", async () => {
    const chain = await collectPreviewChain(
      PAGE,
      reader({
        [PAGE]:
          '<link rel="stylesheet" href="app.css"><script type="module" src="main.js"></script>',
        "D:/ws/site/app.css": '@import "base.css";',
        "D:/ws/site/main.js": 'import "./scene/index.js";',
        "D:/ws/site/scene/index.js": 'export { m } from "./model.js";',
        "D:/ws/site/scene/model.js": 'const g = await import("../loaders/gltf.js");',
      }),
    );
    expect(chain.truncated).toBe(false);
    // 广度优先：同层内先 script 后 link。
    expect(chain.files).toEqual([
      "D:/ws/site/main.js",
      "D:/ws/site/app.css",
      "D:/ws/site/scene/index.js",
      "D:/ws/site/base.css",
      "D:/ws/site/scene/model.js",
      "D:/ws/site/loaders/gltf.js",
    ]);
  });

  it("循环引用不会死循环，也不重复", async () => {
    const chain = await collectPreviewChain(
      PAGE,
      reader({
        [PAGE]: '<script type="module" src="a.js"></script>',
        "D:/ws/site/a.js": 'import "./b.js";',
        "D:/ws/site/b.js": 'import "./a.js"; import "./c.js";',
        "D:/ws/site/c.js": 'import "./a.js";',
      }),
    );
    expect(chain.files).toEqual(["D:/ws/site/a.js", "D:/ws/site/b.js", "D:/ws/site/c.js"]);
  });

  it("深度上限：超过的层不追，并标记 truncated", async () => {
    const files: Record<string, string> = { [PAGE]: '<script src="m0.js"></script>' };
    for (let i = 0; i < 5; i += 1) files[`D:/ws/site/m${i}.js`] = `import "./m${i + 1}.js";`;
    const chain = await collectPreviewChain(PAGE, reader(files), { maxDepth: 3, maxFiles: 50 });
    expect(chain.files).toEqual(["D:/ws/site/m0.js", "D:/ws/site/m1.js", "D:/ws/site/m2.js"]);
    expect(chain.truncated).toBe(true);
  });

  it("文件数上限：收满即停，并标记 truncated", async () => {
    const imports = Array.from({ length: 10 }, (_, i) => `import "./f${i}.js";`).join("\n");
    const chain = await collectPreviewChain(
      PAGE,
      reader({ [PAGE]: '<script src="main.js"></script>', "D:/ws/site/main.js": imports }),
      { maxDepth: 5, maxFiles: 4 },
    );
    expect(chain.files).toHaveLength(4);
    expect(chain.truncated).toBe(true);
  });

  it("默认上限是具名常量", () => {
    expect(PREVIEW_CHAIN_MAX_DEPTH).toBeGreaterThan(0);
    expect(PREVIEW_CHAIN_MAX_FILES).toBeGreaterThan(0);
  });
});
