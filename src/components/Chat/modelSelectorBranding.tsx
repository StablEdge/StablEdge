import { Tooltip } from "antd";
import { useTranslation } from "react-i18next";
import { EyeFilled } from "@ant-design/icons";
import { Cpu, Eye } from "../../shared/ui/icons";
import type { ThinkingEffort } from "../../stores/modelStore";
import type { ModelBrand } from "../../stores/modelCatalog";
import { EFFORT_RANK } from "../../stores/modelCatalog";
import { tChat } from "../../i18n/t";
import { prepareSvg } from "../../features/model-branding/prepareSvg";
import { BRAND_ICON_BY_ID } from "../../features/model-branding/brandIcons";
import vipRaw from "../../assets/llm-icons/vip.svg?raw";

/** access_scope 取值：专属（仅授权可见/可用）。其余视为共享。 */
export const ACCESS_SCOPE_DEDICATED = "dedicated";

/** 品牌归属只看目录下发的 `brand`（P-013）；素材表里没有的 id 或没有品牌时回退通用图标。 */
const rawForBrand = (brand: ModelBrand | undefined): string | null =>
  (brand && BRAND_ICON_BY_ID.get(brand.id)) || null;

const FALLBACK_COMPANY_KEY = "model.fallbackCompany";

/** 级联首列分组名：目录品牌的显示名；没有品牌的归入「其他」。 */
export function companyForModel(model: { brand?: ModelBrand } | null | undefined): string {
  return model?.brand?.name ?? tChat(FALLBACK_COMPANY_KEY);
}

/**
 * 渲染品牌图标：内联矢量并以 `currentColor` 填充，跟随上下文文字颜色，
 * 在亮/暗主题下都可见；素材里的 fill-opacity 原样保留。无匹配则回退 Cpu。
 */
export function ModelIcon({
  brand,
  size = 14,
  dedicated = false,
}: {
  brand?: ModelBrand;
  size?: number;
  dedicated?: boolean;
}) {
  const raw = dedicated ? vipRaw : rawForBrand(brand);
  if (!raw) return <Cpu size={size} className="shrink-0" />;
  return <BrandSvgIcon raw={raw} size={size} />;
}

/** 任意单色品牌 SVG（模型、部署方案）的统一渲染，经 {@link prepareSvg}。 */
export function BrandSvgIcon({ raw, size = 14 }: { raw: string; size?: number }) {
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
      dangerouslySetInnerHTML={{ __html: prepareSvg(raw, size) }}
    />
  );
}

/**
 * 模型能力角标：多模态（蓝色小眼睛）+ 专属（橙色 ScheduleOutlined）。
 * 两者均以 Tooltip 文字提示，悬停分别显示"多模态"/"专属"。
 * 目录声明不支持工具的模型另标一个短标签「仅对话」（P-038），不加说明。
 */
export function ModelCapBadges({
  multimodal,
  dedicated,
  chatOnly,
  eyeClassName,
}: {
  multimodal?: boolean;
  dedicated?: boolean;
  chatOnly?: boolean;
  eyeClassName: string;
}) {
  const { t } = useTranslation("chat");
  return (
    <>
      {multimodal && (
        <Tooltip title={t("model.multimodal")} placement="top">
          <span className="inline-flex shrink-0 cursor-help">
            <Eye size={13} className={eyeClassName} />
          </span>
        </Tooltip>
      )}
      {dedicated && (
        <Tooltip title={t("model.dedicatedGroup")} placement="top">
          <span className="inline-flex shrink-0 cursor-help text-brand">
            <EyeFilled style={{ fontSize: 13 }} />
          </span>
        </Tooltip>
      )}
      {chatOnly && (
        <span className="shrink-0 text-micro text-fg-subtle" data-testid="model-chat-only">
          {t("model.chatOnly")}
        </span>
      )}
    </>
  );
}

/** 按展示顺序（低<中<高<最大）排序档位菜单，不可变副本。 */
export const sortEfforts = (efforts: ThinkingEffort[]): ThinkingEffort[] =>
  [...efforts].sort((a, b) => (EFFORT_RANK[a.id] ?? 99) - (EFFORT_RANK[b.id] ?? 99));
