/**
 * 图片类工具卡的路径解析：契约在工具的文本产物 / 入参上，前端只做解析，
 * 所以历史记录里已落库的轮次也要能直接回放成图片。
 */
import { describe, expect, it } from "vitest";
import {
  extractJsonStringArray,
  extractToolImagePaths,
  isImageToolCall,
  isScreenshotToolCall,
} from "./toolImages";

const SCREENSHOT_OUTPUT = [
  "已截取 2/2 块显示器。需要理解整个桌面时，请逐张查看以下全部截图：",
  "显示器 0: screenshot-0.png (12345 bytes)",
  "路径: C:\\Users\\me\\conversations\\t1\\in\\screenshot-0.png",
  "显示器 1: screenshot-1.png (23456 bytes)",
  "路径: C:\\Users\\me\\conversations\\t1\\in\\screenshot-1.png",
].join("\n");

describe("toolImages", () => {
  it("take_screenshot：每块显示器一张，按产物里的路径行解析", () => {
    expect(extractToolImagePaths("take_screenshot", '{"monitor":null}', SCREENSHOT_OUTPUT)).toEqual(
      [
        "C:\\Users\\me\\conversations\\t1\\in\\screenshot-0.png",
        "C:\\Users\\me\\conversations\\t1\\in\\screenshot-1.png",
      ],
    );
  });

  it("take_screenshot：执行中 / 失败时没有图片", () => {
    expect(extractToolImagePaths("take_screenshot", "{}", undefined)).toEqual([]);
    expect(extractToolImagePaths("take_screenshot", "{}", "截图失败: no display")).toEqual([]);
  });

  it("browser(action=screenshot) 与旧版 browser_screenshot 都按截图处理", () => {
    const output = "浏览器截图已保存: browser.png (100 bytes)\n路径: /tmp/t1/in/browser.png";
    expect(isScreenshotToolCall("browser", '{"action":"screenshot"}')).toBe(true);
    expect(isScreenshotToolCall("browser", '{"action":"navigate"}')).toBe(false);
    expect(isScreenshotToolCall("browser_screenshot", "{}")).toBe(true);
    expect(extractToolImagePaths("browser", '{"action":"screenshot"}', output)).toEqual([
      "/tmp/t1/in/browser.png",
    ]);
  });

  it("view_image：产物到达后只展示通过校验的图片，否则先按入参预览", () => {
    const input = '{"paths":["/a/one.png","/a/missing.png"]}';
    expect(extractToolImagePaths("view_image", input)).toEqual(["/a/one.png", "/a/missing.png"]);
    const output = [
      "已请求查看 1 张图片，将按以下顺序作为图片块出现在下一轮：",
      "1. /a/one.png (321 bytes)",
      "未通过校验：",
      "- /a/missing.png：文件不存在或不可读",
    ].join("\n");
    expect(extractToolImagePaths("view_image", input, output)).toEqual(["/a/one.png"]);
  });

  it("analyze_image(s)：图片来自入参，产物是描述文字", () => {
    expect(
      extractToolImagePaths("analyze_image", '{"path":"/a/b.jpg","question":"?"}', "一只猫"),
    ).toEqual(["/a/b.jpg"]);
    expect(
      extractToolImagePaths(
        "analyze_images",
        '{"paths":["/a/1.png","/a/2.webp","/a/1.png"]}',
        "两张图",
      ),
    ).toEqual(["/a/1.png", "/a/2.webp"]);
  });

  it("creative_image：从结果路径行解析单图和多图", () => {
    const output = [
      "生图完成，共 2 张。",
      "任务 ID: task-1",
      "路径: thread/out/creative-image-task-1-1.png",
      "路径: thread/out/creative-image-task-1-2.webp",
    ].join("\n");
    expect(extractToolImagePaths("creative_image", "{}", output)).toEqual([
      "thread/out/creative-image-task-1-1.png",
      "thread/out/creative-image-task-1-2.webp",
    ]);
  });

  it("过滤非图片扩展名与空值", () => {
    expect(
      extractToolImagePaths("analyze_images", '{"paths":["/a/doc.pdf","", "/a/x.PNG"]}'),
    ).toEqual(["/a/x.PNG"]);
  });

  it("流式未闭合的 paths 数组也能抠出已闭合的字符串", () => {
    expect(extractJsonStringArray('{"paths":["/a/1.png","/a/2.p', "paths")).toEqual(["/a/1.png"]);
    expect(extractJsonStringArray('{"question":"x"', "paths")).toEqual([]);
  });

  it("isImageToolCall 覆盖全部图片工具", () => {
    expect(isImageToolCall("take_screenshot", "{}")).toBe(true);
    expect(isImageToolCall("view_image", "{}")).toBe(true);
    expect(isImageToolCall("analyze_image", "{}")).toBe(true);
    expect(isImageToolCall("analyze_images", "{}")).toBe(true);
    expect(isImageToolCall("creative_image", "{}")).toBe(true);
    expect(isImageToolCall("browser", '{"action":"screenshot"}')).toBe(true);
    expect(isImageToolCall("browser", '{"action":"click"}')).toBe(false);
    expect(isImageToolCall("read", '{"path":"a.png"}')).toBe(false);
  });
});
