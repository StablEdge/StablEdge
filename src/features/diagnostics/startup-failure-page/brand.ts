import appIconUrl from "../../../assets/app-icon.svg";
import { BRAND } from "../../../generated/brand";
import { DISPLAY_NAME } from "../../../platform/buildFlavor";

export interface StartupBrand {
  /** 产品显示名。 */
  name: string;
  /** logo 地址：打包的静态资源 URL，或品牌生成物里的 data URL；`null` 时页面不画 logo。 */
  logoSrc: string | null;
}

/**
 * 启动失败页的品牌适配：页面只通过这个函数取产品名和 logo，不直接读品牌来源。
 *
 * 读 Q-278 的品牌生成物 `src/generated/brand.ts`：
 *
 * - `name`：默认品牌取形态的产品名 `DISPLAY_NAME`（Me 为 StablEdge Me），定制品牌取 `BRAND.displayName`
 * - `logoSrc = BRAND.aboutLogo ?? BRAND.appIcon ?? appIconUrl`
 *
 * 默认品牌下 `aboutLogo` 和 `appIcon` 都是 `null`，退回现在打包的应用图标。
 * 两个字段都是 data URL，页面用 `<img src>` 渲染，静态资源 URL 和 data URL 都能直接用。
 */
export function startupBrand(): StartupBrand {
  const name = BRAND.isDefault ? DISPLAY_NAME : BRAND.displayName;
  return { name, logoSrc: BRAND.aboutLogo ?? BRAND.appIcon ?? appIconUrl };
}
