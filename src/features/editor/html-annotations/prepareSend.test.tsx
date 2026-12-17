/**
 * 发送前注释截图处理的单一入口：先异步按实际字节截断，再序列化，最后合并图片附件；
 * 正文引用的截图与附件一一对应，不留悬空路径。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmdMock = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmdMock(...args),
}));

import { HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES } from "../../../generated/htmlAnnotationProtocol";
import { CMD } from "../../../platform/commands";
import { serializeEditable } from "../../../components/Chat/chatInput";
import { composerNodes } from "../../chat/composerContent";
import { htmlAnnotationsIn, htmlAnnotationsInText, type ImageAttachmentLike } from "./chatMarkers";
import { sampleAnnotation } from "./htmlAnnotationTestFixtures";
import { prepareHtmlAnnotationSend } from "./prepareSend";
import { forgetShotBytes, rememberShotBytes } from "./shotBudget";

const KIB = 1024;
const SHOT_BYTES = 500 * KIB;
const SHOT_COUNT = 8;
const SMALL_STAT_BYTES = 50 * KIB;
const USER_IMAGE: ImageAttachmentLike = {
  path: "D:/pics/user.png",
  name: "user.png",
  mime_type: "image/png",
};

function composerWith(paths: readonly string[], text = ""): HTMLElement {
  const root = document.createElement("div");
  if (text) root.append(document.createTextNode(text));
  paths.forEach((path, index) => {
    const ref = sampleAnnotation({ id: index + 1, screenshot: path });
    root.append(...composerNodes([{ kind: "htmlAnnotationRef", ref }]));
  });
  return root;
}

function shotPathsInText(text: string): string[] {
  return htmlAnnotationsInText(text).flatMap((a) => (a.screenshot ? [a.screenshot] : []));
}

describe("prepareHtmlAnnotationSend", () => {
  beforeEach(() => {
    forgetShotBytes();
    invokeCmdMock.mockReset();
  });

  it("先截断再序列化：正文里的截图与合并后的附件一一对应，无悬空路径", async () => {
    const paths = Array.from({ length: SHOT_COUNT }, (_, i) => `t1/in/p${i}.jpg`);
    paths.forEach((path) => rememberShotBytes(path, SHOT_BYTES));
    const root = composerWith(paths, "  看这里  ");

    const { text, images } = await prepareHtmlAnnotationSend(root, [USER_IMAGE], serializeEditable);

    const keptCount = Math.floor(HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES / SHOT_BYTES);
    const shotImages = images.slice(1).map((image) => image.path);
    expect(images[0]).toBe(USER_IMAGE);
    expect(shotImages).toHaveLength(keptCount);
    expect(shotPathsInText(text)).toEqual(shotImages);
    expect(htmlAnnotationsInText(text)).toHaveLength(SHOT_COUNT);
    expect(text).toBe(serializeEditable(root).trim());
    expect(text.startsWith("看这里")).toBe(true);
  });

  it("异步读实际大小：小截图不被保守值误截", async () => {
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.FS_STAT) return { size: SMALL_STAT_BYTES, is_file: true, modified_ms: null };
      throw new Error(`unexpected ${cmd}`);
    });
    const paths = Array.from({ length: SHOT_COUNT + 1 }, (_, i) => `t1/in/s${i}.jpg`);
    const root = composerWith(paths);

    const { images } = await prepareHtmlAnnotationSend(root, [], serializeEditable);

    expect(images.map((image) => image.path)).toEqual(paths);
    expect(htmlAnnotationsIn(root).every((a) => a.screenshot !== null)).toBe(true);
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.FS_STAT, { path: paths[0] });
  });

  it("没有注释截图时图片原样返回（同一引用），正文照常序列化", async () => {
    const root = composerWith([], "  只有文字  ");
    const input = [USER_IMAGE];

    const { text, images } = await prepareHtmlAnnotationSend(root, input, serializeEditable);

    expect(images).toBe(input);
    expect(text).toBe("只有文字");
    expect(invokeCmdMock).not.toHaveBeenCalled();
  });

  it("序列化发生在截断之后", async () => {
    const paths = Array.from({ length: SHOT_COUNT }, (_, i) => `t1/in/o${i}.jpg`);
    paths.forEach((path) => rememberShotBytes(path, SHOT_BYTES));
    const root = composerWith(paths);
    const seen: (string | null)[][] = [];
    const serialize = (el: HTMLElement) => {
      seen.push(htmlAnnotationsIn(el).map((a) => a.screenshot));
      return serializeEditable(el);
    };

    await prepareHtmlAnnotationSend(root, [], serialize);

    expect(seen).toHaveLength(1);
    expect(seen[0].filter((shot) => shot === null).length).toBeGreaterThan(0);
  });
});
