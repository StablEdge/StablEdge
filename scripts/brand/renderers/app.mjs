// 应用前端渲染器：写出 src/generated/brand.ts（关于页等显示层只读这一份）。
import fs from "node:fs";
import path from "node:path";

import {
  APP_ICON_FILE,
  GENERATED,
  GENERATED_NOTICE,
  MAX_LICENSE_BYTES,
  POWERED_BY_NAME,
} from "../constants.mjs";
import { imageDataUrl } from "../images.mjs";
import { resolveBrandPath } from "../load.mjs";

const UTF8_BOM = "\uFEFF";
const KIB = 1024;

function licenseText(brand) {
  if (brand.license.file === null) return null;
  const file = resolveBrandPath(brand, brand.license.file);
  const bytes = fs.readFileSync(file);
  if (bytes.length > MAX_LICENSE_BYTES) {
    throw new Error(`license.file：超过上限 ${MAX_LICENSE_BYTES / KIB}KB`);
  }
  const text = bytes.toString("utf8");
  return text.startsWith(UTF8_BOM) ? text.slice(UTF8_BOM.length) : text;
}

function aboutLogo(brand) {
  if (brand.aboutLogo === null) return null;
  return imageDataUrl(resolveBrandPath(brand, brand.aboutLogo), "aboutLogo");
}

// 默认品牌（icons.dir 为 null）给 null：显示层沿用自带图标，不把默认图标嵌进生成物。
function appIcon(brand) {
  if (brand.icons.dir === null) return null;
  const file = path.join(resolveBrandPath(brand, brand.icons.dir), APP_ICON_FILE);
  return imageDataUrl(file, `icons.dir/${APP_ICON_FILE}`);
}

/** 生成 brand.ts 的取值（与 BrandInfo 字段一一对应）。 */
export function appBrandValues(brand) {
  return {
    displayName: brand.displayName,
    publisher: brand.publisher,
    copyright: brand.copyright,
    website: brand.website,
    supportEmail: brand.supportEmail,
    licenseText: licenseText(brand),
    aboutLogo: aboutLogo(brand),
    appIcon: appIcon(brand),
    poweredBy: brand.poweredBy,
    poweredByName: POWERED_BY_NAME,
    isDefault: brand.isDefault,
  };
}

const HEADER = `// ${GENERATED_NOTICE}。字段说明见 docs/品牌配置.md。

// 纯静态模块：不 import 运行期模块、不调命令；不设的字段为 null 或空串。

/** 显示层读取的品牌信息（身份层不在这里，0.4.6 锁定）。 */
export interface BrandInfo {
  /** 产品显示名：关于页品牌头。 */
  readonly displayName: string;
  /** 发布者；空串表示不显示。 */
  readonly publisher: string;
  /** 版权声明；空串表示不显示。 */
  readonly copyright: string;
  /** 官网地址；空串表示不显示。 */
  readonly website: string;
  /** 支持邮箱；空串表示不显示。 */
  readonly supportEmail: string;
  /** 许可协议全文（构建时嵌入）；null 表示不显示。 */
  readonly licenseText: string | null;
  /** 关于页品牌头图（data URL）；null 时用主题标志。 */
  readonly aboutLogo: string | null;
  /** 应用图标（icons.dir 下 ${APP_ICON_FILE} 的 data URL）；null 时用自带图标。 */
  readonly appIcon: string | null;
  /** 是否在关于页底部显示 Powered by。 */
  readonly poweredBy: boolean;
  /** Powered by 署名，固定值。 */
  readonly poweredByName: string;
  /** 是否默认品牌：默认品牌下关于页与原版逐项一致。 */
  readonly isDefault: boolean;
}
`;

export function render(brand) {
  const values = appBrandValues(brand);
  const field = ([key, value]) => `  ${key}: ${JSON.stringify(value)},`;
  const lines = Object.entries(values).map(field);
  const body = `\nexport const BRAND: BrandInfo = {\n${lines.join("\n")}\n} as const;\n`;
  return [{ path: GENERATED.APP_TS, content: `${HEADER}${body}` }];
}
