import { describe, expect, it } from "vitest";
import { emptyPrefs } from "./openWithPrefs";
import type { OpenRequest, OpenSource, OpenWithPrefs } from "./openWithTypes";
import { actionForChoice, resolveOpenAction } from "./resolveOpenAction";

const DEFAULTS = emptyPrefs("windows");

function resolve(
  path: string,
  source: OpenSource,
  extra: Partial<OpenRequest> = {},
  prefs: OpenWithPrefs = DEFAULTS,
  editorVisible = true,
) {
  return resolveOpenAction({ path, source, ...extra }, { prefs, editorVisible });
}

describe("actionForChoice", () => {
  it("maps abstract choices to actions", () => {
    expect(actionForChoice("app")).toEqual({ kind: "app" });
    expect(actionForChoice("system")).toEqual({ kind: "system" });
    expect(actionForChoice("browser")).toEqual({ kind: "browser" });
    expect(actionForChoice("reveal")).toEqual({ kind: "reveal" });
    expect(actionForChoice("external:word")).toEqual({ kind: "external", editorId: "word" });
    expect(actionForChoice("handler:tok")).toEqual({ kind: "handler", token: "tok" });
  });
});

describe("resolveOpenAction", () => {
  it("sends folders to the system and honours Ctrl-click", () => {
    expect(resolve("D:/p", "chatPath", { isDirectory: true })).toEqual({ kind: "system" });
    const prefs = { ...DEFAULTS, exts: { docx: "system" as const } };
    expect(resolve("D:/a.docx", "chatPath", { direct: true }, prefs)).toEqual({ kind: "app" });
  });

  it("opens the chooser from the file tree when the editor pane is hidden", () => {
    expect(resolve("D:/a.docx", "fileTree", {}, DEFAULTS, false)).toEqual({ kind: "chooser" });
    expect(resolve("D:/a.docx", "fileTree", {}, DEFAULTS, true)).toEqual({ kind: "app" });
    // 其它入口不受编辑器栏影响。
    expect(resolve("D:/a.docx", "chatPath", {}, DEFAULTS, false)).toEqual({ kind: "app" });
  });

  it("keeps the lightbox unless images are set to the system app locally", () => {
    expect(resolve("D:/a.png", "imageLightbox")).toEqual({ kind: "lightbox" });
    const prefs = { ...DEFAULTS, categories: { image: "system" as const } };
    expect(resolve("D:/a.png", "imageLightbox", {}, prefs)).toEqual({ kind: "system" });
    expect(resolve("/a.png", "imageLightbox", { remote: true }, prefs)).toEqual({
      kind: "lightbox",
    });
  });

  it("follows the configured choice for every other source", () => {
    const prefs = {
      ...DEFAULTS,
      categories: { office: "system" as const },
      exts: { xlsx: "external:excel" as const, html: "browser" as const },
    };
    expect(resolve("D:/a.docx", "git", {}, prefs)).toEqual({ kind: "system" });
    expect(resolve("D:/a.xlsx", "toolCard", {}, prefs)).toEqual({
      kind: "external",
      editorId: "excel",
    });
    expect(resolve("D:/a.html", "searchResult", {}, prefs)).toEqual({ kind: "browser" });
    expect(resolve("D:/a.zip", "artifact")).toEqual({ kind: "reveal" });
  });

  it("falls back to the system app for types the app cannot show (tif)", () => {
    // tif 属于图片大类（默认应用内），但应用内只有不支持页。
    expect(resolve("D:/a.tif", "chatPath")).toEqual({ kind: "system" });
    expect(resolve("D:/a.tif", "fileTree")).toEqual({ kind: "system" });
  });

  it("never lets a tampered preference run an executable", () => {
    const prefs = { ...DEFAULTS, exts: { exe: "system" as const, ps1: "system" as const } };
    expect(resolve("D:/setup.exe", "chatPath", {}, prefs)).toEqual({ kind: "reveal" });
    expect(resolve("D:/run.ps1", "chatPath", {}, prefs)).toEqual({ kind: "app" });
  });

  it("routes remote paths in-app and reports types the app cannot show", () => {
    const prefs = { ...DEFAULTS, categories: { office: "system" as const } };
    expect(resolve("/srv/a.docx", "chatPath", { remote: true }, prefs)).toEqual({ kind: "app" });
    expect(resolve("/srv/a.zip", "fileTree", { remote: true })).toEqual({
      kind: "remoteUnsupported",
    });
  });

  it("plays web-playable local videos in the media viewer by default", () => {
    expect(resolve("D:/a.mp4", "chatPath")).toEqual({ kind: "mediaViewer" });
    expect(resolve("D:/a.webm", "artifact")).toEqual({ kind: "mediaViewer" });
    expect(resolve("D:/a.mkv", "chatPath")).toEqual({ kind: "system" });
    expect(resolve("/srv/a.mp4", "chatPath", { remote: true })).toEqual({
      kind: "remoteUnsupported",
    });
    const prefs = { ...DEFAULTS, exts: { mp4: "system" as const } };
    expect(resolve("D:/a.mp4", "chatPath", {}, prefs)).toEqual({ kind: "system" });
  });

  it("hands local plugin packages to install review from every source, never the editor", () => {
    const install = { kind: "pluginInstall" };
    const sources = ["fileTree", "artifact", "chatPath", "toolCard", "searchResult"] as const;
    for (const source of sources) {
      expect(resolve("D:/out/a.seplugin", source), source).toEqual(install);
    }
    // 编辑器栏隐藏时文件树也不弹选择框；Ctrl 点击、手改的偏好都不让它进编辑器。
    expect(resolve("D:/out/a.SEPLUGIN", "fileTree", {}, DEFAULTS, false)).toEqual(install);
    expect(resolve("D:/out/a.seplugin", "chatPath", { direct: true })).toEqual(install);
    const prefs = { ...DEFAULTS, exts: { seplugin: "app" as const } };
    expect(resolve("D:/out/a.seplugin", "git", {}, prefs)).toEqual(install);
    // 远程插件包装不了，提示下载。
    expect(resolve("/srv/a.seplugin", "fileTree", { remote: true })).toEqual({
      kind: "remoteUnsupported",
    });
  });

  it("hands local theme packages to theme import review, never the editor", () => {
    const review = { kind: "themeImport" };
    const sources = ["fileTree", "artifact", "chatPath", "toolCard", "searchResult"] as const;
    for (const source of sources) {
      expect(resolve("D:/out/Night.sdt", source), source).toEqual(review);
    }
    expect(resolve("D:/out/Night.SDT", "fileTree", {}, DEFAULTS, false)).toEqual(review);
    expect(resolve("D:/out/Night.sdt", "chatPath", { direct: true })).toEqual(review);
    const prefs = { ...DEFAULTS, exts: { sdt: "app" as const } };
    expect(resolve("D:/out/Night.sdt", "git", {}, prefs)).toEqual(review);
    // 远程主题包宿主读不到，提示下载。
    expect(resolve("/srv/Night.sdt", "chatPath", { remote: true })).toEqual({
      kind: "remoteUnsupported",
    });
    // 只认最后一段的后缀。
    expect(resolve("D:/out/Night.sdt.txt", "chatPath")).toEqual({ kind: "app" });
  });
});
