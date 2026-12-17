import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { BROWSER_TAB_STATE } from "../components/editor/constants";
import { absolutePathToFileUrl, newBrowserTab } from "./editorTabs";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const reloadBrowserTab = vi.hoisted(() => vi.fn());
const editorState = vi.hoisted(() => ({ tabs: [] as unknown[], reloadBrowserTab }));

vi.mock("../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));
vi.mock("./editorStore", () => ({ useEditorStore: { getState: () => editorState } }));

import {
  affectsLocalPreview,
  fileUrlToLocalPath,
  localPreviewWatchList,
  recordLocalPreviewBaseline,
  reloadChangedLocalPreviews,
  reloadLocalPreviewIfChanged,
  resetLocalPreviewReloadForTest,
} from "./localPreviewReload";

const PAGE = "D:\\ws\\site\\index.html";
/** 页面引用了同目录的 style.css、子目录脚本、以及上一级目录的共享图片。 */
const PAGE_HTML =
  '<html><head><link rel="stylesheet" href="style.css"><script src="js/app.js"></script></head>' +
  '<body><img src="../shared/logo.png"><a href="other.html">x</a></body></html>';

function hotPreview(path = PAGE, uuid = "p1") {
  return {
    ...newBrowserTab({ url: absolutePathToFileUrl(path), uuid }),
    state: BROWSER_TAB_STATE.HOT,
  };
}

/** 按路径给修改时间；页面正文固定为 PAGE_HTML。 */
function stubDisk(modified: Record<string, number> | number, html = PAGE_HTML) {
  invokeCmdMock.mockImplementation((cmd: string, args?: { path?: string }) => {
    const path = (args?.path ?? "").replace(/\//g, "\\");
    const mtime = typeof modified === "number" ? modified : (modified[path] ?? 1);
    if (cmd === CMD.FS_STAT) return Promise.resolve({ size: 1, is_file: true, modified_ms: mtime });
    if (cmd === CMD.FS_READ_TEXT_HEAD) {
      return Promise.resolve({ text: html, truncated: false, total_size: html.length });
    }
    return Promise.resolve(undefined);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetLocalPreviewReloadForTest();
  editorState.tabs = [];
});

describe("fileUrlToLocalPath", () => {
  it("是 absolutePathToFileUrl 的逆运算（含中文与空格）", () => {
    expect(fileUrlToLocalPath(absolutePathToFileUrl("D:\\项目 a\\页.html"))).toBe(
      "D:/项目 a/页.html",
    );
    expect(fileUrlToLocalPath(absolutePathToFileUrl("/home/u/a.html"))).toBe("/home/u/a.html");
    expect(fileUrlToLocalPath("https://example.com/a.html")).toBeNull();
  });
});

describe("affectsLocalPreview", () => {
  it("只有页面本身与它引用的资源（含 ../）算影响", async () => {
    stubDisk(1);
    const watched = await localPreviewWatchList(PAGE);
    expect(affectsLocalPreview(watched, ["d:/ws/site/index.html"])).toBe(true);
    expect(affectsLocalPreview(watched, ["D:\\ws\\site\\style.css"])).toBe(true);
    expect(affectsLocalPreview(watched, ["D:\\ws\\site\\js\\app.js"])).toBe(true);
    expect(affectsLocalPreview(watched, ["D:\\ws\\shared\\logo.png"])).toBe(true);
    // 同目录下页面没引用的文件、导航链接、别的目录都不算。
    expect(affectsLocalPreview(watched, ["D:\\ws\\site\\css\\app.css"])).toBe(false);
    expect(affectsLocalPreview(watched, ["D:\\ws\\site\\other.html"])).toBe(false);
    expect(affectsLocalPreview(watched, ["D:\\ws\\other\\index.html"])).toBe(false);
    expect(affectsLocalPreview(watched, ["D:\\ws\\site-b\\x.js"])).toBe(false);
  });
});

describe("reloadChangedLocalPreviews", () => {
  it("已知改动路径命中页面引用的资源时重载 hot 预览标签", async () => {
    stubDisk(1);
    const tab = hotPreview();
    editorState.tabs = [tab];
    await expect(reloadChangedLocalPreviews(["D:\\ws\\site\\style.css"])).resolves.toBe(1);
    expect(reloadBrowserTab).toHaveBeenCalledWith(tab.id);
  });

  it("../ 引用的资源变化会刷新", async () => {
    const tab = hotPreview();
    editorState.tabs = [tab];
    stubDisk(1);
    await reloadChangedLocalPreviews(null);
    reloadBrowserTab.mockClear();

    stubDisk({ "D:\\ws\\shared\\logo.png": 2 });
    await reloadChangedLocalPreviews(["D:\\ws\\shared\\logo.png"]);
    expect(reloadBrowserTab).toHaveBeenCalledWith(tab.id);
  });

  it("页面放在项目根目录时，根目录下无关文件变化不刷新", async () => {
    const root = "D:\\ws\\index.html";
    const tab = hotPreview(root);
    editorState.tabs = [tab];
    stubDisk(1);
    await reloadChangedLocalPreviews(null);
    reloadBrowserTab.mockClear();

    stubDisk({ "D:\\ws\\src\\main.ts": 2, "D:\\ws\\README.md": 2 });
    await reloadChangedLocalPreviews(["D:\\ws\\src\\main.ts", "D:\\ws\\README.md"]);
    expect(reloadBrowserTab).not.toHaveBeenCalled();
  });

  it("同一目录下、但页面没有引用的文件变化不触发重载", async () => {
    const tab = hotPreview();
    editorState.tabs = [tab];
    stubDisk(1);
    await reloadChangedLocalPreviews(null);
    reloadBrowserTab.mockClear();

    stubDisk({ "D:\\ws\\site\\unused.css": 2 });
    await reloadChangedLocalPreviews(["D:\\ws\\site\\unused.css"]);
    expect(reloadBrowserTab).not.toHaveBeenCalled();
  });

  it("无关路径不重载；cold 标签与非 file 标签不处理", async () => {
    stubDisk(1);
    const cold = { ...hotPreview(PAGE, "p2"), state: BROWSER_TAB_STATE.COLD };
    const web = {
      ...newBrowserTab({ url: "https://example.com", uuid: "w" }),
      state: BROWSER_TAB_STATE.HOT,
    };
    editorState.tabs = [hotPreview(), cold, web];
    await reloadChangedLocalPreviews(["D:\\ws\\elsewhere\\a.txt"]);
    expect(reloadBrowserTab).not.toHaveBeenCalled();
  });

  it("路径未知时比较页面与依赖的修改时间，未变化不重复刷新", async () => {
    const tab = hotPreview();
    editorState.tabs = [tab];
    stubDisk(1);
    await reloadChangedLocalPreviews(["D:\\ws\\elsewhere\\a.txt"]);
    reloadBrowserTab.mockClear();

    await reloadChangedLocalPreviews(null);
    expect(reloadBrowserTab).not.toHaveBeenCalled();

    // 页面没变、只有依赖的 CSS 变了：全量刷新也能发现。
    stubDisk({ "D:\\ws\\site\\style.css": 2 });
    await reloadChangedLocalPreviews(null);
    expect(reloadBrowserTab).toHaveBeenCalledWith(tab.id);
  });
});

describe("reloadLocalPreviewIfChanged", () => {
  it("相对基线没变不重载，页面或依赖变了才重载", async () => {
    const tab = hotPreview();
    editorState.tabs = [tab];
    stubDisk(1);
    await recordLocalPreviewBaseline(tab.id, PAGE);
    await expect(reloadLocalPreviewIfChanged(tab.id)).resolves.toBe(false);
    expect(reloadBrowserTab).not.toHaveBeenCalled();

    stubDisk({ [PAGE]: 5 });
    await expect(reloadLocalPreviewIfChanged(tab.id)).resolves.toBe(true);
    expect(reloadBrowserTab).toHaveBeenCalledWith(tab.id);
  });
});
