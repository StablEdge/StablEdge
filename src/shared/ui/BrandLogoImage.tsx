/**
 * 主题品牌标志（`brand.logo`）的图片：和被替换的官方标志同尺寸、等比缩进方框，不拉伸。
 * 传 `label` 时作为带名字的图片给读屏；不传按装饰处理。
 */
export function BrandLogoImage({
  url,
  size,
  label,
  className,
}: {
  url: string;
  size: number;
  label?: string;
  className?: string;
}) {
  return (
    <img
      src={url}
      width={size}
      height={size}
      alt={label ?? ""}
      aria-hidden={label ? undefined : true}
      draggable={false}
      data-brand-logo=""
      className={`block select-none object-contain${className ? ` ${className}` : ""}`}
    />
  );
}
