import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { logger } from "../../platform/log";
import {
  activationMode,
  isWindowLaunchPlugin,
  usePluginActivationStore,
  type PluginActivationMode,
} from "../plugin-workspace/pluginActivationStore";
import { DetailSection } from "./pluginDetailUi";

const MODES: PluginActivationMode[] = ["on_demand", "resident"];
/** 两套文案标题统一叫「使用方式」（用户 12-02），只有选项和说明不同。 */
const USAGE_TITLE = "plugins.detail.section.usage";

/** 无界面插件：常驻 = 每轮签给 Agent。 */
const AGENT_COPY = {
  title: USAGE_TITLE,
  resident: "plugins.activation.resident",
  onDemand: "plugins.activation.onDemand",
  residentHint: "plugins.activation.residentHint",
  onDemandHint: "plugins.activation.onDemandHint",
  saveFailed: "plugins.activation.saveFailed",
} as const;

/** 外置窗口插件：同一组控件，常驻 = 随应用启动打开主窗口，手动 = 在「能力」里点开。 */
const WINDOW_COPY = {
  title: USAGE_TITLE,
  resident: "plugins.activation.window.resident",
  onDemand: "plugins.activation.window.onDemand",
  residentHint: "plugins.activation.window.residentHint",
  onDemandHint: "plugins.activation.window.onDemandHint",
  saveFailed: "plugins.activation.window.saveFailed",
} as const;

export function PluginActivationModeField({ plugin }: { plugin: KnowledgePlugin }) {
  const { t } = useTranslation("kb");
  const copy = isWindowLaunchPlugin(plugin) ? WINDOW_COPY : AGENT_COPY;
  const mode = usePluginActivationStore((state) => activationMode(state, plugin.pluginId));
  const setStoreMode = usePluginActivationStore((state) => state.setMode);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const setMode = async (value: PluginActivationMode) => {
    setSaving(true);
    setFailed(false);
    try {
      await setStoreMode(plugin.pluginId, value);
    } catch (error) {
      setFailed(true);
      logger.warn("plugin activation mode save failed", {
        pluginId: plugin.pluginId,
        error: String(error),
      });
    } finally {
      setSaving(false);
    }
  };
  return (
    <DetailSection title={t(copy.title)} testId="plugin-usage">
      <div role="radiogroup" className="inline-flex rounded-md border border-line p-0.5">
        {MODES.map((value) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={mode === value}
            disabled={saving}
            onClick={() => void setMode(value)}
            className={`rounded px-3 py-1 text-caption transition-colors ${
              mode === value
                ? "bg-brand-500/10 font-medium text-brand-500"
                : "text-fg-muted hover:text-fg"
            }`}
          >
            {t(value === "resident" ? copy.resident : copy.onDemand)}
          </button>
        ))}
      </div>
      <p className="text-caption text-fg-muted">
        {t(mode === "resident" ? copy.residentHint : copy.onDemandHint)}
      </p>
      {failed && <p className="text-caption text-danger">{t(copy.saveFailed)}</p>}
    </DetailSection>
  );
}
