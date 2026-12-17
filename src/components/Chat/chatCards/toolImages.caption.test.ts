/**
 * 生图结果的说明（Q-284）：提示词与模型都在 `creative_image` 的入参里，随历史落库，
 * 所以新旧对话都直接从入参解析；对话卡与查看器图组共用 `creativeImageCaption`。
 */
import { describe, expect, it } from "vitest";
import {
  creativeImageCaption,
  creativeImageCardInfo,
  TOOL_NAME_CREATIVE_IMAGE,
} from "./toolImages";

const INPUT = JSON.stringify({
  prompt: "一只橘猫趴在键盘上",
  model: "Seedream 4.0",
  count: 2,
  aspect_ratio: "16:9",
});

describe("creativeImageCaption", () => {
  it("读出提示词与模型", () => {
    expect(creativeImageCaption(TOOL_NAME_CREATIVE_IMAGE, INPUT)).toEqual({
      prompt: "一只橘猫趴在键盘上",
      model: "Seedream 4.0",
    });
  });

  it("没有 model 时只带提示词，不带空的 model 字段", () => {
    const caption = creativeImageCaption(TOOL_NAME_CREATIVE_IMAGE, '{"prompt":"橘猫"}');
    expect(caption).toEqual({ prompt: "橘猫" });
    expect(caption && "model" in caption).toBe(false);
  });

  it("提示词为空或缺失时没有说明", () => {
    expect(creativeImageCaption(TOOL_NAME_CREATIVE_IMAGE, '{"prompt":"  ","model":"m"}')).toBe(
      undefined,
    );
    expect(creativeImageCaption(TOOL_NAME_CREATIVE_IMAGE, '{"model":"m"}')).toBeUndefined();
    expect(creativeImageCaption(TOOL_NAME_CREATIVE_IMAGE, "")).toBeUndefined();
  });

  it("流式未拼全的入参：已闭合的字段照样读出", () => {
    expect(
      creativeImageCaption(TOOL_NAME_CREATIVE_IMAGE, '{"prompt":"橘猫","model":"Seedream 4.0","co'),
    ).toEqual({ prompt: "橘猫", model: "Seedream 4.0" });
  });

  it("非生图工具一律没有说明", () => {
    expect(creativeImageCaption("view_image", INPUT)).toBeUndefined();
    expect(creativeImageCaption("analyze_image", INPUT)).toBeUndefined();
    expect(creativeImageCaption("take_screenshot", INPUT)).toBeUndefined();
  });
});

describe("creativeImageCardInfo", () => {
  it("生图卡的占位参数与说明一起给出", () => {
    expect(creativeImageCardInfo(TOOL_NAME_CREATIVE_IMAGE, INPUT)).toEqual({
      count: 2,
      aspectRatio: "16:9",
      prompt: "一只橘猫趴在键盘上",
      model: "Seedream 4.0",
    });
  });

  it("缺省 count 为 1，没有提示词时 prompt 为空串", () => {
    expect(creativeImageCardInfo(TOOL_NAME_CREATIVE_IMAGE, "{}")).toEqual({
      count: 1,
      aspectRatio: "",
      prompt: "",
    });
  });

  it("非生图工具返回 undefined", () => {
    expect(creativeImageCardInfo("view_image", INPUT)).toBeUndefined();
  });
});
