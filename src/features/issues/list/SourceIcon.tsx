/**
 * 来源标签前的 14px 图标（界面稿 5）：查 `SOURCE_ICON_OF`。渠道 / 品牌图是单色剪影，跟标签文字色走；
 * 燕子是标题栏同一个组件（平时黑白灰三色，悬停扫成蓝），画布不留边，边长按设备像素取整。
 * 归到「外部平台」的来源用通用地球图标。只做装饰，读屏读旁边的来源名。
 */
import { Github, Globe } from "../../../shared/ui/icons";
import { FoldSwallowMark } from "../../../shared/ui/FoldSwallowMark";
import { FOLD_VIEWBOX } from "../../../shared/ui/foldSwallowConstants";
import { brandIconHtml } from "../../app-open/appBrandIcons";
import { ChannelBrandIcon, monochromeGlyph } from "../../remote-control/ChannelBrandIcon";
import type { SourceTagKey } from "./filterConstants";
import {
  foldIconSize,
  SOURCE_ICON_BOX_CLASS,
  SOURCE_ICON_OF,
  SOURCE_ICON_SIZE,
  type SourceIconSpec,
} from "./sourceIconConstants";

/** 缓存键前缀：和远端控制的渠道图标共用同一份单色缓存，不撞名。 */
const BRAND_CACHE_PREFIX = "brand:";

function BrandGlyph({ slug }: { slug: string }) {
  const raw = brandIconHtml(slug);
  if (!raw) return <Github size={SOURCE_ICON_SIZE} aria-hidden />;
  return (
    <span
      className="inline-flex"
      dangerouslySetInnerHTML={{
        __html: monochromeGlyph(`${BRAND_CACHE_PREFIX}${slug}`, raw, SOURCE_ICON_SIZE),
      }}
    />
  );
}

function Glyph({ spec }: { spec: SourceIconSpec }) {
  switch (spec.kind) {
    case "channel":
      return <ChannelBrandIcon kind={spec.channel} size={SOURCE_ICON_SIZE} />;
    case "brand":
      return <BrandGlyph slug={spec.slug} />;
    case "swallow":
      return (
        <FoldSwallowMark
          size={foldIconSize(SOURCE_ICON_SIZE, window.devicePixelRatio || 1)}
          viewBox={FOLD_VIEWBOX.TIGHT}
        />
      );
    case "generic":
      return <Globe size={SOURCE_ICON_SIZE} aria-hidden />;
  }
}

export function SourceIcon({ tag }: { tag: SourceTagKey }) {
  const spec = SOURCE_ICON_OF[tag];
  return (
    <span aria-hidden data-source-icon={spec.kind} className={SOURCE_ICON_BOX_CLASS}>
      <Glyph spec={spec} />
    </span>
  );
}
