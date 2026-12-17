/**
 * 把内联 SVG 调整为指定尺寸、填充跟随 currentColor（模型图标与部署方案图标共用）。
 * 兼容不同来源：纯黑(#000000)/深灰(#2c2c2c) 填充统一改 currentColor；
 * 根节点 width/height 无论是 1em 还是具体像素，都改成目标尺寸（viewBox 负责缩放）。
 * 只替换第一处 width / height，所以根节点必须先写这两个属性。
 */
export function prepareSvg(raw: string, size: number): string {
  return raw
    .replace(/fill="#000000"/g, 'fill="currentColor"')
    .replace(/fill="#2c2c2c"/gi, 'fill="currentColor"')
    .replace(/width="[^"]+"/, `width="${size}"`)
    .replace(/height="[^"]+"/, `height="${size}"`);
}
