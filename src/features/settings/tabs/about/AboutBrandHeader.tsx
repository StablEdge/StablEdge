/**
 * 关于页顶部的品牌头。
 * - 默认品牌（方案 2.11）：只有当前主题带了 `brand.logo` 才出现，标志下面保留一行小字
 *   「产品名 · 版本号」（产品名取 DISPLAY_NAME，Me 为 StablEdge Me），换了标志也认得出是哪个软件。官方外观不显示这一块，版面照旧。
 * - 非默认品牌（品牌配置，docs/品牌配置.md）：始终显示。标志取品牌的 aboutLogo，没有就用主题标志、
 *   再没有用品牌应用图标；下面是品牌显示名和「v版本号 · 发布者」。
 */
import { useTranslation } from "react-i18next";
import { BRAND, type BrandInfo } from "../../../../generated/brand";
import { DISPLAY_NAME } from "../../../../platform/buildFlavor";
import { BrandLogoImage } from "../../../../shared/ui/BrandLogoImage";
import { useBrandLogoUrl } from "../../../../shared/ui/brandLogo";

const ABOUT_LOGO_SIZE_PX = 56;

export function AboutBrandHeader({
  version,
  brand = BRAND,
}: {
  version: string | null;
  brand?: BrandInfo;
}) {
  const { t } = useTranslation("settings");
  const logoUrl = useBrandLogoUrl("account");
  const versionText = version ? `v${version}` : t("about.unknown");
  if (!brand.isDefault) {
    const brandLogo = brand.aboutLogo ?? logoUrl ?? brand.appIcon;
    return (
      <div className="flex flex-col items-center gap-1 py-4" data-testid="about-brand-header">
        {brandLogo ? (
          <BrandLogoImage url={brandLogo} size={ABOUT_LOGO_SIZE_PX} label={brand.displayName} />
        ) : null}
        <p className="mt-1 text-title font-semibold text-fg">{brand.displayName}</p>
        <p className="text-caption text-fg-muted">
          {brand.publisher
            ? t("about.brandMeta", { version: versionText, publisher: brand.publisher })
            : versionText}
        </p>
      </div>
    );
  }
  if (!logoUrl) return null;
  return (
    <div className="flex flex-col items-center gap-2 py-4" data-testid="about-brand-header">
      <BrandLogoImage url={logoUrl} size={ABOUT_LOGO_SIZE_PX} label={t("about.brandLogo")} />
      <p className="text-caption text-fg-muted">
        {t("about.brandLine", { brand: DISPLAY_NAME, version: versionText })}
      </p>
    </div>
  );
}
