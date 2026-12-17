import { FolderOpen } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { pickDirectoryPath } from "../../../../platform/dialog";
import { IMAGE_GEN_DEFAULT_TIMEOUT_SECS, VIDEO_GEN_DEFAULT_TIMEOUT_SECS } from "../../constants";
import { INPUT_CLASS, LABEL_CLASS } from "../fieldStyles";
import { TaskVariableRefInput, type TaskVariableContext } from "./TaskVariableRefInput";

export function ConfigFieldsMediaGenerate({
  nodeType,
  config,
  onChange,
  ...variableContext
}: TaskVariableContext & {
  nodeType: "image_gen" | "video_gen";
  config: Record<string, unknown>;
  onChange: (patch: Record<string, unknown>) => void;
}) {
  const { t } = useTranslation("tasks");
  const defaultTimeout =
    nodeType === "video_gen" ? VIDEO_GEN_DEFAULT_TIMEOUT_SECS : IMAGE_GEN_DEFAULT_TIMEOUT_SECS;

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-caption text-fg-secondary">
        {t("form.mediaNodeBlockedHint")}
      </div>

      <div>
        <label className={LABEL_CLASS}>{t("form.outputDir")}</label>
        <div className="flex items-center gap-1.5">
          <input
            value={String(config.output_dir ?? "")}
            readOnly
            placeholder={t("form.outputDirPlaceholder")}
            className={INPUT_CLASS}
          />
          <button
            type="button"
            onClick={() => {
              void pickDirectoryPath({
                title: t("action.pickOutputDir"),
                defaultPath: String(config.output_dir ?? "") || undefined,
              }).then((dir) => {
                if (dir) onChange({ output_dir: dir });
              });
            }}
            title={t("action.pickOutputDir")}
            className="shrink-0 rounded-lg border border-line-strong p-2 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
          >
            <FolderOpen size={14} />
          </button>
        </div>
      </div>

      <div>
        <label className={LABEL_CLASS}>{t("form.prompt")}</label>
        <TaskVariableRefInput
          value={String(config.prompt ?? "")}
          onChange={(prompt) => onChange({ prompt })}
          variableContext={variableContext}
          multiline
          rows={5}
        />
      </div>

      <div>
        <label className={LABEL_CLASS}>{t("form.modelKey")}</label>
        <input
          value={String(config.model_key ?? "")}
          onChange={(event) => onChange({ model_key: event.target.value })}
          placeholder={t("form.mediaGatewayPending")}
          className={INPUT_CLASS}
        />
      </div>

      {nodeType === "video_gen" && (
        <>
          <div>
            <label className={LABEL_CLASS}>{t("form.aspectRatio")}</label>
            <input
              value={String(config.aspect_ratio ?? "16:9")}
              onChange={(event) => onChange({ aspect_ratio: event.target.value })}
              className={INPUT_CLASS}
            />
          </div>
          <div>
            <label className={LABEL_CLASS}>{t("form.durationSeconds")}</label>
            <input
              type="number"
              min={1}
              value={Number(config.duration_sec ?? 5)}
              onChange={(event) => onChange({ duration_sec: Number(event.target.value) })}
              className={INPUT_CLASS}
            />
          </div>
        </>
      )}

      <div>
        <label className={LABEL_CLASS}>{t("form.timeout")}</label>
        <input
          type="number"
          min={1}
          value={config.timeout_secs == null ? "" : String(config.timeout_secs)}
          onChange={(event) =>
            onChange({
              timeout_secs: event.target.value === "" ? null : Number(event.target.value),
            })
          }
          placeholder={t("form.timeoutPlaceholder", { seconds: defaultTimeout })}
          className={INPUT_CLASS}
        />
      </div>
    </div>
  );
}
