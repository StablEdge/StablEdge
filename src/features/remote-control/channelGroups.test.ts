import { describe, expect, it } from "vitest";
import { channelGroupsFor, isSimplifiedChinese } from "./channelGroups";

const CN = ["lark", "dingtalk", "wecom", "wechat", "qq"];
const GLOBAL = ["slack", "telegram", "discord"];

const shape = (locale: string | null | undefined) =>
  channelGroupsFor(locale).map((group) => [group.id, group.kinds]);

describe("channelGroupsFor", () => {
  it("简体中文：常用是国内常见渠道，更多是 Slack / Telegram / Discord", () => {
    expect(shape("zh-CN")).toEqual([
      ["common", CN],
      ["more", GLOBAL],
      ["general", ["webhook"]],
    ]);
  });

  it("不带地区的 zh 按简体处理", () => {
    expect(shape("zh")).toEqual(shape("zh-CN"));
    expect(shape("zh-Hans")).toEqual(shape("zh-CN"));
    expect(shape("zh_SG")).toEqual(shape("zh-CN"));
  });

  it("繁体中文与其它语言反过来", () => {
    const flipped = [
      ["common", GLOBAL],
      ["more", CN],
      ["general", ["webhook"]],
    ];
    expect(shape("zh-TW")).toEqual(flipped);
    expect(shape("zh-HK")).toEqual(flipped);
    expect(shape("zh-Hant-CN")).toEqual(flipped);
    expect(shape("en-US")).toEqual(flipped);
    expect(shape("ar-EG")).toEqual(flipped);
    expect(shape("")).toEqual(flipped);
    expect(shape(undefined)).toEqual(flipped);
  });

  it("每次返回新数组，调用方改了也不污染下一次", () => {
    channelGroupsFor("zh-CN")[0].kinds.pop();
    expect(channelGroupsFor("zh-CN")[0].kinds).toEqual(CN);
  });

  it("isSimplifiedChinese 不把 zh 开头以外的语言当中文", () => {
    expect(isSimplifiedChinese("zh-cn")).toBe(true);
    expect(isSimplifiedChinese("zu-ZA")).toBe(false);
    expect(isSimplifiedChinese("en-CN")).toBe(false);
  });
});
