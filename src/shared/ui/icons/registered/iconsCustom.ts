/**
 * 主题图标登记表（自绘）：lucide 里没有、由我们按 lucide 网格自己画的图标。手工维护，
 * `scripts/theme-icons-migrate.mjs` 重写分段登记表时跳过本文件；名字不得与 lucide 图标重名。
 * 新增后同样跑 `npm run codegen:theme-icons`。
 */
import { MosaicBoxIcon, MosaicBrushIcon } from "../screenshotIcons";
import { themedIcon } from "../themedIcon";

export const MosaicBox = themedIcon("MosaicBox", MosaicBoxIcon);
export const MosaicBrush = themedIcon("MosaicBrush", MosaicBrushIcon);
