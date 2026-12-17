import { describe, expect, it } from "vitest";
import { isBuiltinSupportedExt, pluginRoutableExt } from "./builtinSupport";
import { emptyPrefs } from "./openWithPrefs";
import type { OpenRequest, OpenSource, OpenWithPrefs } from "./openWithTypes";
import { resolveOpenAction, type PluginEditorOpenContext } from "./resolveOpenAction";

const DEFAULTS = emptyPrefs("windows");
const DRAW = { pluginId: "com.example.draw", editorId: "drawio" };
const WITH_DRAW: PluginEditorOpenContext = { candidates: [DRAW], remembered: null };

function resolve(
  path: string,
  pluginEditor: PluginEditorOpenContext | undefined,
  extra: Partial<OpenRequest> & { source?: OpenSource } = {},
  prefs: OpenWithPrefs = DEFAULTS,
) {
  const { source = "chatPath", ...rest } = extra;
  return resolveOpenAction({ path, source, ...rest }, { prefs, editorVisible: true, pluginEditor });
}

describe("builtin support for the plugin branch", () => {
  it("treats unregistered and inApp:none extensions as unsupported", () => {
    expect(isBuiltinSupportedExt("drawio")).toBe(false);
    expect(isBuiltinSupportedExt("tif")).toBe(false);
    expect(isBuiltinSupportedExt("md")).toBe(true);
    expect(isBuiltinSupportedExt("png")).toBe(true);
  });

  it("skips files without an extension and dot files", () => {
    expect(pluginRoutableExt("D:/p/Makefile")).toBeNull();
    expect(pluginRoutableExt("D:/p/.env")).toBeNull();
    expect(pluginRoutableExt("D:/p/.gitignore")).toBeNull();
    expect(pluginRoutableExt("D:/p/a.")).toBeNull();
    expect(pluginRoutableExt("D:/p/A.DrawIO")).toBe("drawio");
  });
});

describe("resolveOpenAction plugin branch", () => {
  it("keeps today's behaviour when no plugin editor is a candidate", () => {
    for (const path of ["D:/a.drawio", "D:/a.md", "D:/a.tif", "D:/.env"]) {
      const none = resolve(path, undefined);
      expect(resolve(path, { candidates: [], remembered: null })).toEqual(none);
      expect(
        resolve(path, { candidates: [], remembered: "plugin:com.example.draw/drawio" }),
      ).toEqual(none);
    }
    expect(resolve("D:/a.drawio", undefined)).toEqual({ kind: "app" });
  });

  it("never takes over extensions the built-in editor supports, even when remembered", () => {
    const remembered = { candidates: [DRAW], remembered: "plugin:com.example.draw/drawio" };
    expect(resolve("D:/a.md", WITH_DRAW)).toEqual({ kind: "app" });
    expect(resolve("D:/a.md", remembered)).toEqual({ kind: "app" });
    expect(resolve("D:/a.png", remembered)).toEqual({ kind: "app" });
  });

  it("prompts for unsupported extensions with candidates and nothing remembered", () => {
    expect(resolve("D:/a.drawio", WITH_DRAW)).toEqual({ kind: "pluginPrompt" });
    expect(resolve("D:/a.tif", WITH_DRAW)).toEqual({ kind: "pluginPrompt" });
  });

  it("only prompts when some candidate is a default-priority editor", () => {
    const option = { ...DRAW, priority: "option" };
    const onlyOption = { candidates: [option], remembered: null };
    expect(resolve("D:/a.drawio", onlyOption)).toEqual(resolve("D:/a.drawio", undefined));
    expect(resolve("D:/a.tif", onlyOption)).toEqual(resolve("D:/a.tif", undefined));
    const mixed = { candidates: [option, { ...DRAW, editorId: "full", priority: "default" }] };
    expect(resolve("D:/a.drawio", { ...mixed, remembered: null })).toEqual({
      kind: "pluginPrompt",
    });
    // 记住的是 option 编辑器（例如插件升级前记下的）时照样直接打开。
    const remembered = { candidates: [option], remembered: "plugin:com.example.draw/drawio" };
    expect(resolve("D:/a.drawio", remembered)).toEqual({ kind: "pluginEditor", ...DRAW });
  });

  it("opens the remembered plugin while it is still a candidate", () => {
    const remembered = { candidates: [DRAW], remembered: "plugin:com.example.draw/drawio" };
    expect(resolve("D:/a.drawio", remembered)).toEqual({ kind: "pluginEditor", ...DRAW });
  });

  it("falls back to the prompt when the remembered plugin is gone", () => {
    const other = { pluginId: "com.example.other", editorId: "x" };
    const stale = { candidates: [other], remembered: "plugin:com.example.draw/drawio" };
    expect(resolve("D:/a.drawio", stale)).toEqual({ kind: "pluginPrompt" });
  });

  it("uses the original rules when the default way was remembered", () => {
    const remembered = { candidates: [DRAW], remembered: "default" };
    expect(resolve("D:/a.drawio", remembered)).toEqual(resolve("D:/a.drawio", undefined));
    expect(resolve("D:/a.tif", remembered)).toEqual({ kind: "system" });
  });

  it("does not route dot files, remote files or explicit settings to plugins", () => {
    expect(resolve("D:/.drawio", WITH_DRAW)).toEqual(resolve("D:/.drawio", undefined));
    expect(resolve("D:/a.drawio", WITH_DRAW, { remote: true })).toEqual({ kind: "app" });
    // image 类只允许 app / system / handler：显式设成 system 时尊重设置，不弹插件提示。
    const prefs = { ...DEFAULTS, exts: { tif: "system" as const } };
    expect(resolve("D:/a.tif", WITH_DRAW, {}, prefs)).toEqual({ kind: "system" });
  });

  it("runs before the choice rules but after direct, chooser and lightbox", () => {
    expect(resolve("D:/a.drawio", WITH_DRAW, { direct: true })).toEqual({ kind: "app" });
    expect(
      resolveOpenAction(
        { path: "D:/a.drawio", source: "fileTree" },
        { prefs: DEFAULTS, editorVisible: false, pluginEditor: WITH_DRAW },
      ),
    ).toEqual({ kind: "chooser" });
    expect(resolve("D:/a.tif", WITH_DRAW, { source: "imageLightbox" })).toEqual({
      kind: "lightbox",
    });
  });
});
