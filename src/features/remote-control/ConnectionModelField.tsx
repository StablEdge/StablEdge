import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { ModelCascader } from "../../components/Chat/ModelSelector";
import { useModelStore } from "../../stores/modelStore";
import { FieldHint } from "./FieldHint";

/**
 * 连接的对话模型。必填：远端每一轮都要一个真实模型，没有就只能回"请先 !model"。
 * 对方在对话里用 `!model` 选过的优先，这里是那条对话没选时的默认。
 */
export function ConnectionModelField({
  value,
  disabled = false,
  hintAsIcon = false,
  onChange,
}: {
  value: string | null | undefined;
  disabled?: boolean;
  /** 说明收进标题旁的图标；"未配置"的提醒仍然外露。 */
  hintAsIcon?: boolean;
  onChange: (modelKey: string) => void;
}) {
  const { t } = useTranslation("kb");
  const models = useModelStore((state) => state.models);
  const loadModels = useModelStore((state) => state.loadModels);
  const missing = !value;

  useEffect(() => {
    if (models.length === 0) void loadModels();
  }, [models.length, loadModels]);

  return (
    <section>
      <div className="mb-1.5 flex items-center gap-1.5">
        <h4 className="text-caption font-medium text-fg-secondary">{t("channel.model.label")}</h4>
        {hintAsIcon && <FieldHint text={t("channel.model.hint")} />}
      </div>
      <ModelCascader
        models={models}
        selectedKey={value ?? ""}
        placement="down"
        triggerVariant="field"
        disabled={disabled}
        onSelectModel={(key) => {
          if (key && key !== "auto") onChange(key);
        }}
      />
      {(missing || !hintAsIcon) && (
        <p className={`mt-1.5 text-caption ${missing ? "text-danger" : "text-fg-subtle"}`}>
          {t(missing ? "channel.model.required" : "channel.model.hint")}
        </p>
      )}
    </section>
  );
}
