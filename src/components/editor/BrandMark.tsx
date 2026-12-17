/**
 * StablEdge 品牌标志 T1：8×8 像素燕子（路径取自 `logo-design/final/svg/mark-blue.svg`，
 * 只要标志、不要底板）。
 *
 * - 填色用 `currentColor`，颜色由调用处的语义 token 决定（如首页的 `text-brand-500`），
 *   随主题变化；这里不写死品牌色。
 * - 像素画用 `crispEdges` 关掉抗锯齿，边缘不会糊；尺寸取 8 的整数倍时每格都是整像素。
 * - 当前账号的主题带了 `brand.logo` 时换成主题标志（同尺寸）。
 */
import { BrandLogoImage } from "../../shared/ui/BrandLogoImage";
import { useBrandLogoUrl } from "../../shared/ui/brandLogo";

const MARK_PATH =
  "M4 0h2v1h-2zM2 1h3v1h-3zM2 2h4v1h-4zM0 3h8v1h-8zM1 4h6v1h-6zM3 5h3v1h-3zM4 6h3v1h-3zM6 7h2v1h-2z";

export function BrandMark({ className, size = 28 }: { className?: string; size?: number }) {
  const logoUrl = useBrandLogoUrl("account");
  if (logoUrl) return <BrandLogoImage url={logoUrl} size={size} className={className} />;
  return (
    <svg
      viewBox="0 0 8 8"
      width={size}
      height={size}
      className={className}
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      <path fill="currentColor" d={MARK_PATH} />
    </svg>
  );
}
