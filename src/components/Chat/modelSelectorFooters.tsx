import { Tooltip } from "antd";
import { useTranslation } from "react-i18next";
import type { ChatModel, ModelPricing } from "../../stores/modelStore";
import type { PromptCacheTtl } from "../../stores/promptCacheTtlStore";
import { promptCacheTtlOptions } from "../../stores/promptCacheTtlSupport";
import { pricingLines } from "./modelSelectorFormatting";

/**
 * 模型详情列底部的两条信息带。
 *
 * 从 `ModelSelector` 抽出来是因为那个文件贴着 500 行硬线，而这两块各自完整、
 * 只依赖当前模型，搬走不牵连级联菜单的交互状态。
 */

/** 详情列底部信息带：只用一条细分隔线与上方档位区隔开，不再另铺底色。 */
const FOOTER_CLASS = "shrink-0 border-t border-chat-divider px-2.5 py-2";

/** 缓存有效期切换：目录给了几档就列几档（P-013）；不能选的模型只说明无需选择。 */
export function PromptCacheTtlFooter({
  model,
  value,
  saving,
  onSelect,
}: {
  model: ChatModel | undefined;
  value: PromptCacheTtl;
  saving?: boolean;
  onSelect: (next: PromptCacheTtl) => void;
}) {
  const { t } = useTranslation("chat");
  const options = promptCacheTtlOptions(model);

  return (
    <div className={FOOTER_CLASS}>
      {/* 模型不认的时长摆出来是假控件，所以只在目录列了档位时才给开关。 */}
      {options.length > 0 ? (
        <>
          <div className="mb-2 text-caption text-fg-muted">{t("model.promptCacheTtl")}</div>
          <div className="grid auto-cols-fr grid-flow-col gap-0.5 rounded-chat-control bg-chat-block p-0.5">
            {options.map((option) => (
              <button
                key={option}
                type="button"
                disabled={saving}
                aria-pressed={value === option}
                onClick={() => onSelect(option)}
                className={`rounded-chat-tag px-2 py-1 text-caption transition-colors disabled:opacity-50 ${
                  value === option
                    ? "bg-surface-overlay font-medium text-fg shadow-sm"
                    : "text-fg-muted hover:text-fg"
                }`}
              >
                {t(`model.promptCacheTtl.${option}`)}
              </button>
            ))}
          </div>
        </>
      ) : (
        <div className="text-caption text-fg-subtle">{t("model.promptCacheTtl.unsupported")}</div>
      )}
    </div>
  );
}

/** 单价：输入/输出常显，思考与缓存读写等细分档悬停展开。 */
export function ModelPriceFooter({ pricing }: { pricing: ModelPricing | undefined }) {
  const { t } = useTranslation("chat");
  const { headline, extra } = pricingLines(pricing);

  if (headline.length === 0 && extra.length === 0) return null;

  return (
    <Tooltip
      title={
        extra.length > 0 ? (
          // 浮层是 portal 出去的，继承不到面板上的 `text-caption`，不显式写
          // 就会掉回 antd 默认字号，比下面的价格行大一号。
          <div className="flex flex-col gap-1 text-caption whitespace-nowrap">
            {extra.map(({ labelKey, amount }) => (
              <div key={labelKey} className="flex items-center justify-between gap-3">
                <span>{t(labelKey)}</span>
                <span className="font-mono">{amount}</span>
              </div>
            ))}
          </div>
        ) : (
          ""
        )
      }
      placement="left"
    >
      {/* 列高已锁死，细分档只能走悬停（光标变问号），不写说明行（维护者 12-14 代定）。 */}
      <div
        className={`${FOOTER_CLASS} flex flex-col gap-1 text-fg-subtle ${
          extra.length > 0 ? "cursor-help" : ""
        }`}
      >
        {headline.map(({ labelKey, amount }) => (
          <div key={labelKey} className="flex justify-between items-center">
            <span>{t(labelKey)}</span>
            <span className="font-mono">{amount}</span>
          </div>
        ))}
      </div>
    </Tooltip>
  );
}
