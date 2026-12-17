import { useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Shuffle, X } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { useModelStore } from "../../../../stores/modelStore";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { ModelCascader } from "../../../../components/Chat/ModelSelector";
import { SettingsControlRow, SettingsSection } from "../../ui/SettingsRows";
import { MAX_FALLBACK_CHAIN_LENGTH } from "../../../chat/model-failover/constants";
import { moveFallbackModel } from "../../../chat/model-failover/fallbackChain";

const ICON_SIZE = 14;
const ICON_BUTTON_CLASS =
  "rounded-chat-control p-1.5 text-fg-muted transition-colors hover:bg-chat-hover hover:text-fg-secondary disabled:cursor-not-allowed disabled:opacity-40";

type IconButtonProps = {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
};

function IconButton({ label, disabled, onClick, children }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={ICON_BUTTON_CLASS}
    >
      {children}
    </button>
  );
}

/** 兜底模型链：主模型失败时按此顺序切换；链空或用尽时 sidecar 从已开通模型里随机选。 */
export function FallbackChainSection() {
  const { t } = useTranslation("settings");
  const models = useModelStore((s) => s.models);
  const chain = useModelStore((s) => s.fallbackModels);
  const setFallbackModels = useModelStore((s) => s.setFallbackModels);
  const [failure, setFailure] = useState<string | null>(null);

  const save = (next: string[]) => {
    setFailure(null);
    setFallbackModels(next).catch((error: unknown) =>
      setFailure(t("model.fallbackChain.saveFailed", { error: String(error) })),
    );
  };
  const labelOf = (key: string) => models.find((m) => m.key === key)?.displayName || key;
  const full = chain.length >= MAX_FALLBACK_CHAIN_LENGTH;

  return (
    <>
      <SettingsSection title={t("model.fallbackChain.title")} icon={<Shuffle size={16} />}>
        {chain.length === 0 ? (
          <div className="px-4 py-3.5 text-body text-fg-subtle">
            {t("model.fallbackChain.empty")}
          </div>
        ) : (
          chain.map((key, index) => (
            <SettingsControlRow
              key={key}
              title={`${index + 1}. ${labelOf(key)}`}
              description={
                models.some((m) => m.key === key) ? undefined : t("model.fallbackChain.unavailable")
              }
            >
              <div className="flex justify-end gap-1">
                <IconButton
                  label={t("model.fallbackChain.moveUp")}
                  disabled={index === 0}
                  onClick={() => save(moveFallbackModel(chain, index, -1))}
                >
                  <ArrowUp size={ICON_SIZE} />
                </IconButton>
                <IconButton
                  label={t("model.fallbackChain.moveDown")}
                  disabled={index === chain.length - 1}
                  onClick={() => save(moveFallbackModel(chain, index, 1))}
                >
                  <ArrowDown size={ICON_SIZE} />
                </IconButton>
                <IconButton
                  label={t("model.fallbackChain.remove")}
                  onClick={() => save(chain.filter((item) => item !== key))}
                >
                  <X size={ICON_SIZE} />
                </IconButton>
              </div>
            </SettingsControlRow>
          ))
        )}
        <SettingsControlRow
          title={t("model.fallbackChain.add")}
          description={
            full ? t("model.fallbackChain.full", { max: MAX_FALLBACK_CHAIN_LENGTH }) : undefined
          }
        >
          <ModelCascader
            models={models.filter((m) => !chain.includes(m.key))}
            selectedKey=""
            placement="down"
            triggerVariant="field"
            disabled={full}
            onSelectModel={(key) => key && save([...chain, key])}
          />
        </SettingsControlRow>
      </SettingsSection>
      {failure && (
        <InlineAlert tone="danger" role="alert">
          {failure}
        </InlineAlert>
      )}
    </>
  );
}
