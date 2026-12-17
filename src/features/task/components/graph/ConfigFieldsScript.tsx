/**
 * script 节点的画布配置表单（config 直读直写，展示组件只收 props，F3）。
 *
 * `sourceDraft` / `argsDraft` 是画布会话内的前端暂存键（保存时
 * `graphAdapter.flowNodeToTaskNode` 只挑 wire 键，暂存键自然剥离）；
 * `args` 与 `argsDraft` 同步派生，保证保存瞬间无需再 parse。
 */
import { FolderOpen } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { pickDirectoryPath } from "../../../../platform/dialog";
import { SCRIPT_DEFAULT_TIMEOUT_SECS, SCRIPT_RUNTIMES } from "../../constants";
import type { ScriptRunnerConfig } from "../../nodeConfigTypes";
import { parseLinesText } from "../../utils";
import { INPUT_CLASS, LABEL_CLASS } from "../fieldStyles";

export function ConfigFieldsScript({
  config,
  onChange,
}: {
  config: Record<string, unknown>;
  onChange: (patch: Record<string, unknown>) => void;
}) {
  const typedConfig = config as ScriptRunnerConfig;
  const { t } = useTranslation("tasks");
  const argsText =
    typeof typedConfig.argsDraft === "string"
      ? typedConfig.argsDraft
      : Array.isArray(typedConfig.args)
        ? typedConfig.args.join("\n")
        : "";

  return (
    <div className="flex flex-col gap-3">
      <div>
        <label className={LABEL_CLASS}>{t("form.runtime")}</label>
        <select
          value={typedConfig.runtime === "node" ? "node" : "python"}
          onChange={(e) => onChange({ runtime: e.target.value })}
          className={INPUT_CLASS}
        >
          {SCRIPT_RUNTIMES.map((runtime) => (
            <option key={runtime} value={runtime}>
              {t(runtime === "python" ? "form.runtimePython" : "form.runtimeNode")}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label className={LABEL_CLASS}>{t("form.source")}</label>
        <textarea
          value={String(typedConfig.sourceDraft ?? "")}
          onChange={(e) => onChange({ sourceDraft: e.target.value })}
          rows={10}
          spellCheck={false}
          className={`${INPUT_CLASS} font-mono text-caption resize-y`}
        />
      </div>
      <div>
        <label className={LABEL_CLASS}>{t("form.args")}</label>
        <textarea
          value={argsText}
          onChange={(e) =>
            onChange({ argsDraft: e.target.value, args: parseLinesText(e.target.value) })
          }
          rows={3}
          spellCheck={false}
          className={`${INPUT_CLASS} font-mono text-caption resize-y`}
        />
      </div>
      <div>
        <label className={LABEL_CLASS}>{t("form.scopeDir")}</label>
        <div className="flex items-center gap-1.5">
          <input
            value={String(typedConfig.scopeDir ?? "")}
            onChange={(e) => onChange({ scopeDir: e.target.value })}
            placeholder={t("form.scopeDirPlaceholder")}
            className={INPUT_CLASS}
          />
          <button
            onClick={() => {
              void pickDirectoryPath({ title: t("action.pickDir") }).then((dir) => {
                if (dir) onChange({ scopeDir: dir });
              });
            }}
            title={t("action.pickDir")}
            className="shrink-0 rounded-lg border border-line-strong p-2 text-fg-muted
                       hover:text-fg hover:bg-surface-hover transition-colors"
          >
            <FolderOpen size={14} />
          </button>
        </div>
      </div>
      <div>
        <label className={LABEL_CLASS}>{t("form.timeout")}</label>
        <input
          type="number"
          min={1}
          value={typedConfig.timeoutSecs == null ? "" : String(typedConfig.timeoutSecs)}
          onChange={(e) =>
            onChange({ timeoutSecs: e.target.value === "" ? null : Number(e.target.value) })
          }
          placeholder={t("form.timeoutPlaceholder", { seconds: SCRIPT_DEFAULT_TIMEOUT_SECS })}
          className={INPUT_CLASS}
        />
      </div>
    </div>
  );
}
