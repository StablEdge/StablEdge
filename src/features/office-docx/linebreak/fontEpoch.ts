import { useSyncExternalStore } from "react";

/**
 * 网页字体（@font-face，如应用自带的 HarmonyOS Sans）按需异步加载：加载完成前量到的是回退字体的字宽。
 * 量字时发现字体还没就绪就不缓存，并在它加载完成后推进 epoch，让段落按真实字宽重排、页面重新分页。
 * 系统字体不在 document.fonts 里，check 恒为 true，不受影响。
 *
 * 只看 check 不够：实测 Chromium 在字体面 status 为 loading 时 check 已返回 true（量到的仍是回退字宽，
 * HarmonyOS「：」8.25px，加载结束后 DOM 为 14.66px）。所以 document.fonts 还在加载任何字体时一律视为未就绪，
 * 等这一轮加载结束（fonts.ready，成功或失败都会结束）再推进 epoch。
 * 量字时带上字体栈的话只看栈里点名的字体：栈里没有正在加载的网页字体面时，浏览器排这串字只会用到
 * 已就绪的字体，照常按 check 判断（界面字体在加载时不能让整篇文档的量字都不缓存、字体到了再整篇重排）。
 */
let epoch = 0;
const listeners = new Set<() => void>();
const loading = new Set<string>();
/** 已等过一次的字体 × 字：加载失败后 check 仍为 false，不再反复等（避免重排死循环）。 */
const settled = new Set<string>();
let waitingForSet = false;
let bumpScheduled = false;

type FontSet = Pick<FontFaceSet, "check" | "load"> &
  Partial<Pick<FontFaceSet, "status" | "ready" | "forEach">>;

const familyName = (name: string): string =>
  name
    .trim()
    .replace(/^["']|["']$/g, "")
    .toLowerCase();

/**
 * CSS font-family 值里是否点名了正在加载的字体面；字体集不能枚举（老环境 / 测试替身）时返回 null，
 * 由调用方按「字体集在加载就一律未就绪」处理。
 */
function stackHasLoadingFace(fonts: FontSet, family: string): boolean | null {
  if (typeof fonts.forEach !== "function") return null;
  const names = new Set(family.split(",").map(familyName));
  let hit = false;
  fonts.forEach((face) => {
    if (face.status === "loading" && names.has(familyName(face.family))) hit = true;
  });
  return hit;
}

/** 同一时刻的多个完成信号合并成一次推进：逐字推进会把整篇文档重排成百上千次。 */
function scheduleBump(): void {
  if (bumpScheduled) return;
  bumpScheduled = true;
  queueMicrotask(() => {
    bumpScheduled = false;
    if (loading.size > 0 || waitingForSet) return;
    epoch += 1;
    for (const listener of listeners) listener();
  });
}

function settle(key: string): void {
  loading.delete(key);
  settled.add(key);
  scheduleBump();
}

/** 等 document.fonts 这一轮加载结束（含失败）。 */
function waitForFontSet(fonts: FontSet): void {
  if (waitingForSet) return;
  waitingForSet = true;
  void Promise.resolve(fonts.ready)
    .catch(() => undefined)
    .then(() => {
      waitingForSet = false;
      scheduleBump();
    });
}

/**
 * 字体（CSS font 简写）显示这个字时是否已就绪；没就绪时发起加载，完成后推进 epoch。
 * family = 简写里的 font-family 值：给了就只看栈里点名的字体面是否在加载。
 */
export function docxFontReady(font: string, ch: string, family?: string): boolean {
  const fonts: FontSet | undefined = typeof document === "undefined" ? undefined : document.fonts;
  if (!fonts || typeof fonts.check !== "function") return true;
  if (
    fonts.status === "loading" &&
    (family === undefined || stackHasLoadingFace(fonts, family) !== false)
  ) {
    waitForFontSet(fonts);
    return false;
  }
  const key = `${font}|${ch}`;
  if (settled.has(key)) return true;
  let ready: boolean;
  try {
    ready = fonts.check(font, ch);
  } catch {
    return true;
  }
  if (ready) return true;
  if (!loading.has(key)) {
    loading.add(key);
    void fonts
      .load(font, ch)
      .catch(() => [])
      .then(() => settle(key));
  }
  return false;
}

export function docxFontEpoch(): number {
  return epoch;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const serverEpoch = () => 0;

/** 渲染层订阅：字体加载完成后重排段落、重新分页。 */
export function useDocxFontEpoch(): number {
  return useSyncExternalStore(subscribe, docxFontEpoch, serverEpoch);
}
