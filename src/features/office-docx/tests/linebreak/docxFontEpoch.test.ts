import { afterEach, describe, expect, it, vi } from "vitest";

type FakeFace = { family: string; status: "unloaded" | "loading" | "loaded" | "error" };

type FakeFonts = {
  check: (font: string, text: string) => boolean;
  load: () => Promise<unknown[]>;
  status?: "loading" | "loaded";
  ready?: Promise<unknown>;
  forEach?: (fn: (face: FakeFace) => void) => void;
};

// node 环境跑：用假 document 只提供 fonts。
function installFonts(fonts: FakeFonts | undefined) {
  vi.stubGlobal("document", fonts ? { fonts } : undefined);
}

async function freshModule() {
  vi.resetModules();
  return import("../../linebreak/fontEpoch");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("网页字体就绪与重排 epoch", () => {
  it("没有 document.fonts（jsdom / 老环境）时视为就绪", async () => {
    installFonts(undefined);
    const { docxFontReady, docxFontEpoch } = await freshModule();
    expect(docxFontReady("400 16px X", "字")).toBe(true);
    expect(docxFontEpoch()).toBe(0);
  });

  it("未就绪时发起加载，一批都加载完才推进一次 epoch；之后视为就绪", async () => {
    let loaded = false;
    const resolvers: (() => void)[] = [];
    const load = vi.fn(
      () => new Promise<unknown[]>((resolve) => resolvers.push(() => resolve([]))),
    );
    installFonts({ check: () => loaded, load });
    const { docxFontReady, docxFontEpoch } = await freshModule();
    expect(docxFontReady("400 16px X", "甲")).toBe(false);
    expect(docxFontReady("400 16px X", "乙")).toBe(false);
    expect(docxFontReady("400 16px X", "甲")).toBe(false);
    expect(load).toHaveBeenCalledTimes(2);
    resolvers[0]!();
    await Promise.resolve();
    await Promise.resolve();
    expect(docxFontEpoch()).toBe(0);
    loaded = true;
    resolvers[1]!();
    await vi.waitFor(() => expect(docxFontEpoch()).toBe(1));
    expect(docxFontReady("400 16px X", "甲")).toBe(true);
  });

  it("字体集还在加载时即使 check 为 true 也视为未就绪，这一轮加载结束后推进一次 epoch", async () => {
    let finish: () => void = () => undefined;
    const ready = new Promise<unknown>((resolve) => {
      finish = () => resolve(undefined);
    });
    const load = vi.fn(() => Promise.resolve([]));
    const fonts: FakeFonts = { check: () => true, load, status: "loading", ready };
    installFonts(fonts);
    const { docxFontReady, docxFontEpoch } = await freshModule();
    expect(docxFontReady("400 16px X", "：")).toBe(false);
    expect(docxFontReady("400 16px X", "1")).toBe(false);
    expect(load).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(docxFontEpoch()).toBe(0);
    fonts.status = "loaded";
    finish();
    await vi.waitFor(() => expect(docxFontEpoch()).toBe(1));
    expect(docxFontReady("400 16px X", "：")).toBe(true);
  });

  it("给了字体栈时只看栈里点名的字体面：别的网页字体在加载不影响系统字体的量字", async () => {
    let finish: () => void = () => undefined;
    const ready = new Promise<unknown>((resolve) => {
      finish = () => resolve(undefined);
    });
    const faces: FakeFace[] = [{ family: '"HarmonyOS Sans SC"', status: "loading" }];
    const load = vi.fn(() => Promise.resolve([]));
    const fonts: FakeFonts = {
      check: () => true,
      load,
      status: "loading",
      ready,
      forEach: (fn) => faces.forEach(fn),
    };
    installFonts(fonts);
    const { docxFontReady, docxFontEpoch } = await freshModule();
    // 栈里全是系统字体：照常按 check 判断，就绪、不等这一轮加载。
    expect(docxFontReady('400 16px "宋体", "SimSun"', "甲", '"宋体", "SimSun"')).toBe(true);
    // 栈里点名了正在加载的字体面（大小写、引号不同也算）：未就绪，等这一轮加载结束。
    expect(docxFontReady("400 16px X", "甲", 'X, "harmonyos sans sc"')).toBe(false);
    // 没给字体栈：保守，字体集在加载就一律未就绪。
    expect(docxFontReady("400 16px Y", "乙")).toBe(false);
    expect(load).not.toHaveBeenCalled();
    faces[0]!.status = "loaded";
    fonts.status = "loaded";
    finish();
    await vi.waitFor(() => expect(docxFontEpoch()).toBe(1));
  });

  it("字体集不能枚举时退回保守口径：在加载就一律未就绪", async () => {
    const ready = new Promise<unknown>(() => undefined);
    installFonts({ check: () => true, load: () => Promise.resolve([]), status: "loading", ready });
    const { docxFontReady } = await freshModule();
    expect(docxFontReady('400 16px "宋体"', "甲", '"宋体"')).toBe(false);
  });

  it("加载失败后不再反复等待（避免重排死循环）", async () => {
    const load = vi.fn(() => Promise.reject(new Error("blocked")));
    installFonts({ check: () => false, load });
    const { docxFontReady, docxFontEpoch } = await freshModule();
    expect(docxFontReady("400 16px X", "甲")).toBe(false);
    await vi.waitFor(() => expect(docxFontEpoch()).toBe(1));
    expect(docxFontReady("400 16px X", "甲")).toBe(true);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
