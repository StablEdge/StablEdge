/**
 * 发送时按字节截断注释截图：装不下的截图从 chip 里去掉，正文标记与图片附件都不再引用它，
 * 不留悬空路径。三个发送入口共用 `capHtmlAnnotationShots(Exact)` + `withHtmlAnnotationImages`。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmdMock = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmdMock(...args),
}));

import {
  HTML_ANNOTATION_SHOT_MAX_BYTES,
  HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES,
} from "../../../generated/htmlAnnotationProtocol";
import { CMD } from "../../../platform/commands";
import { composerNodes } from "../../chat/composerContent";
import { readComposerPayload } from "../../chat/composer/composerPayload";
import {
  capHtmlAnnotationShots,
  capHtmlAnnotationShotsExact,
  htmlAnnotationsIn,
  htmlAnnotationsInText,
  withHtmlAnnotationImages,
} from "./chatMarkers";
import { sampleAnnotation } from "./htmlAnnotationTestFixtures";
import { forgetShotBytes, rememberShotBytes } from "./shotBudget";

const KIB = 1024;

function composerWith(shots: { path: string; bytes?: number; file?: string }[]): HTMLElement {
  const root = document.createElement("div");
  shots.forEach(({ path, bytes, file }, index) => {
    if (bytes !== undefined) rememberShotBytes(path, bytes);
    const ref = sampleAnnotation({ id: index + 1, file: file ?? "D:/a.html", screenshot: path });
    root.append(...composerNodes([{ kind: "htmlAnnotationRef", ref }]));
  });
  return root;
}

function totalBytes(paths: readonly string[], sizes: Record<string, number>): number {
  return paths.reduce((sum, path) => sum + sizes[path], 0);
}

describe("发送时按字节截断注释截图", () => {
  beforeEach(() => {
    forgetShotBytes();
    invokeCmdMock.mockReset();
  });

  it("两个文件各 6 张 500KB：只留装得下的，被截掉的条目 screenshot 置 null，无悬空路径", () => {
    const sizes: Record<string, number> = {};
    const shots = ["D:/a.html", "D:/b.html"].flatMap((file, f) =>
      Array.from({ length: 6 }, (_, i) => {
        const path = `t1/in/${f}-${i}.jpg`;
        sizes[path] = 500 * KIB;
        return { path, bytes: sizes[path], file };
      }),
    );
    const root = composerWith(shots);
    const payload = readComposerPayload(root);
    const images = (payload.imageAttachments ?? []).map((image) => image.path);
    const referenced = htmlAnnotationsInText(payload.text).flatMap((a) =>
      a.screenshot ? [a.screenshot] : [],
    );
    // 正文里引用的截图与附件一一对应，没有只在正文里出现的路径。
    expect(referenced).toEqual(images);
    expect(totalBytes(images, sizes)).toBeLessThanOrEqual(HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES);
    expect(images).toHaveLength(Math.floor(HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES / (500 * KIB)));
    // 所有 12 条注释都还在，只是多出来的那些不带截图。
    const annotations = htmlAnnotationsInText(payload.text);
    expect(annotations).toHaveLength(12);
    expect(annotations.filter((a) => a.screenshot === null)).toHaveLength(12 - images.length);
  });

  it("按出现顺序装箱：大图放不下时，后面的小图仍可装进去", () => {
    const big = 400 * KIB;
    const sizes: Record<string, number> = {};
    const shots = Array.from({ length: 8 }, (_, i) => {
      const path = `t1/in/big-${i}.jpg`;
      sizes[path] = big;
      return { path, bytes: big };
    });
    sizes["t1/in/small.jpg"] = 10 * KIB;
    shots.push({ path: "t1/in/small.jpg", bytes: sizes["t1/in/small.jpg"] });
    const root = composerWith(shots);
    capHtmlAnnotationShots(root);
    const kept = htmlAnnotationsIn(root).flatMap((a) => (a.screenshot ? [a.screenshot] : []));
    expect(kept).toContain("t1/in/small.jpg");
    expect(totalBytes(kept, sizes)).toBeLessThanOrEqual(HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES);
  });

  it("字节未知（读不到文件大小）时按单张上限保守计，不会超出总额", () => {
    const root = composerWith(Array.from({ length: 9 }, (_, i) => ({ path: `t1/in/u${i}.jpg` })));
    capHtmlAnnotationShots(root);
    const kept = htmlAnnotationsIn(root).filter((a) => a.screenshot !== null);
    expect(kept).toHaveLength(
      HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES / HTML_ANNOTATION_SHOT_MAX_BYTES,
    );
    const images = withHtmlAnnotationImages([], htmlAnnotationsIn(root));
    expect(images.map((image) => image.path)).toEqual(kept.map((a) => a.screenshot));
  });

  it("异步入口先用 fs_stat 读实际大小：小截图不被保守值误截", async () => {
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.FS_STAT) return { size: 50 * KIB, is_file: true, modified_ms: null };
      throw new Error(`unexpected ${cmd}`);
    });
    const root = composerWith(Array.from({ length: 9 }, (_, i) => ({ path: `t1/in/s${i}.jpg` })));
    await capHtmlAnnotationShotsExact(root);
    expect(htmlAnnotationsIn(root).every((a) => a.screenshot !== null)).toBe(true);
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.FS_STAT, { path: "t1/in/s0.jpg" });
  });
});
