import { useState } from "react";
import { Globe } from "../../shared/ui/icons";
import { FIELD_TEXT_INPUT_CLASS } from "../../shared/ui/fieldControlStyles";

/** 站点图标：有缓存的 data: URL 就显示，缺失 / 解码失败回退地球图标。
 *
 * 底板固定浅色（见调用处 `bg-icon-plate` 图标容器注释），兜底图标颜色也固定用
 * 中性灰而非跟随主题的 `text-fg-muted`——后者在深色模式下会变成浅色文字，
 * 放在固定白底上几乎看不见，等于把"深色图标在深色模式下不可见"的问题原样
 * 平移到了兜底图标上。 */
export function FaviconImage({ src, size = 16 }: { src?: string; size?: number }) {
  const [broken, setBroken] = useState(false);
  if (src && !broken) {
    return (
      <img
        src={src}
        alt=""
        style={{ width: size, height: size }}
        className="object-contain drop-shadow-sm"
        onError={() => setBroken(true)}
      />
    );
  }
  // 固定中性灰（不接语义 token）：底板固定白色，兜底图标颜色也必须固定，不
  // 能跟随 dark: 切换，否则深色模式下 `text-fg-muted` 会变浅、在白底上看不见。
  return <Globe size={size} style={{ color: "#9ca3af" }} />;
}

export function Field({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-caption text-fg-muted">
      <span>{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
        className={`${FIELD_TEXT_INPUT_CLASS} h-8 px-2 py-0`}
      />
    </label>
  );
}
