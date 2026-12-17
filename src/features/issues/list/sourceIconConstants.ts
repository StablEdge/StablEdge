/**
 * 来源标签前的图标（待办历史，界面稿 5「来源图标特写」，用户 11-23 定 A 版）：图标在文字前，14px。
 * - 外部渠道复用现有资源，不另画：飞书用远端控制的渠道图标（`ChannelBrandIcon`，单色跟文字色），
 *   GitHub 用内置应用品牌图标（`app-open/appBrandIcons`，同样换成单色）；
 * - 我们自己的来源（Agent、同事、团队指派、本人）用折纸燕子标题栏版，平时黑白灰三色（`FoldSwallowMark`）。
 * 按来源类别（`SourceTagKey`）查表，业务代码里不写渠道名分支；以后接入新渠道只在表里加一项。
 * 规格表里归到「外部平台」的平台（0.4.7 P1）先用通用地球图标；按行取 `ui.iconRef` 的品牌图留给后续阶段。
 */
import { FOLD_GRID } from "../../../shared/ui/foldSwallowConstants";
import type { ChannelKind } from "../../remote-control/channelCatalog";
import type { SourceTagKey } from "./filterConstants";

/** 图标的标称边长（像素）。 */
export const SOURCE_ICON_SIZE = 14;

export type SourceIconSpec =
  | { kind: "channel"; channel: ChannelKind }
  | { kind: "brand"; slug: string }
  | { kind: "swallow" }
  | { kind: "generic" };

const SWALLOW: SourceIconSpec = { kind: "swallow" };

export const SOURCE_ICON_OF: Readonly<Record<SourceTagKey, SourceIconSpec>> = {
  feishu: { kind: "channel", channel: "lark" },
  github: { kind: "brand", slug: "github" },
  agent: SWALLOW,
  colleague: SWALLOW,
  self: SWALLOW,
  team: SWALLOW,
  external: { kind: "generic" },
};

/** 图标占位：固定 14px 方框，燕子按设备像素取整后可能略大，不裁剪、不撑开行高。 */
export const SOURCE_ICON_BOX_CLASS =
  "mr-1 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center overflow-visible";

/**
 * 燕子的实际边长：每一格取整数个设备像素（至少 1 个），像素图在分数缩放下也不糊、不留缝。
 * 100% 下每格 2px（16px），125% 下每格 2 个设备像素（约 13px），150% 下每格 3 个（16px）。
 */
export function foldIconSize(target: number, dpr: number): number {
  const cells = FOLD_GRID.length;
  const devicePerCell = Math.max(1, Math.round((target * dpr) / cells));
  return (devicePerCell * cells) / dpr;
}
