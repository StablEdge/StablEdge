import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  fetchAgentGeneralSettings,
  patchAgentGeneralSettings,
} from "../settings/tabs/agent/generalSettings";
import { SettingsUnsavedBar } from "../settings/ui/SettingsUnsavedBar";
import { SettingsLearnMore } from "../settings/ui/SettingsLearnMore";
import { SETTINGS_SECTION, useSettingsChanged } from "../settings/useSettingsChanged";
import { ListEditor } from "../../shared/ui/ListEditor";
import { SHADOW_RULE_MAX_CHARS, SHADOW_RULES_MAX } from "./constants";
import { parseShadowRules } from "./shadowRules";

/**
 * 设置页「影子仓库排除规则」：非 git 项目给可写子代理拍快照时，在内置清单（依赖、产物目录）
 * 与项目 `.gitignore` 之外再排除的规则。下次建分支时生效。
 * 一行一条的列表编辑（显示「n/100」，超长的条目就地标红），走底部保存条（X2）：
 * 有未保存修改时可撤销 / 保存，离开前提醒。失焦不自动保存。
 */
export function ShadowExcludesRow({ onError }: { onError: (message: string) => void }) {
  const { t } = useTranslation("settings");
  const [saved, setSaved] = useState<string[] | null>(null);
  const [draft, setDraft] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const adopt = (rules: string[] | undefined) => {
    const next = rules ?? [];
    setSaved(next);
    setDraft(next);
  };

  useEffect(() => {
    let alive = true;
    fetchAgentGeneralSettings()
      .then((settings) => alive && adopt(settings.subagent_shadow_excludes))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const normalized = () => parseShadowRules(draft.join("\n"));
  const dirty = saved !== null && normalized().join("\n") !== saved.join("\n");

  // 终端改了子 Agent 沙箱这组：没有未保存修改就整个跟上；有的话只更新「已保存」，
  // 不冲掉用户正在改的草稿（保存条会按新的已保存值判断是否还有差别）。
  useSettingsChanged([SETTINGS_SECTION.SUBAGENT_WS], () => {
    const keepDraft = dirty;
    fetchAgentGeneralSettings()
      .then((settings) => {
        if (keepDraft) setSaved(settings.subagent_shadow_excludes ?? []);
        else adopt(settings.subagent_shadow_excludes);
      })
      .catch(() => undefined);
  });

  const save = async () => {
    setSaving(true);
    try {
      const next = await patchAgentGeneralSettings({
        subagent_shadow_excludes: normalized(),
      });
      adopt(next.subagent_shadow_excludes);
    } catch (error) {
      onError(t("agent.shadowExcludes.saveFailed", { error: String(error) }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2 px-4 py-3.5" data-testid="shadow-excludes">
      <div className="text-body text-fg">{t("agent.shadowExcludes.title")}</div>
      <div className="text-caption text-fg-muted">
        {t("agent.shadowExcludes.description")}
        <SettingsLearnMore title={t("agent.shadowExcludes.title")}>
          {t("agent.shadowExcludes.descriptionDetail", { max: SHADOW_RULES_MAX })}
        </SettingsLearnMore>
      </div>
      <ListEditor
        monospace
        value={draft}
        onChange={setDraft}
        max={SHADOW_RULES_MAX}
        validate={(rule) =>
          // 与 parseShadowRules 同口径：超长的保存时会被丢掉，这里先标出来。
          rule.length > SHADOW_RULE_MAX_CHARS
            ? t("agent.shadowExcludes.ruleTooLong", { max: SHADOW_RULE_MAX_CHARS })
            : null
        }
        disabled={saved === null}
        ariaLabel={t("agent.shadowExcludes.inputLabel")}
      />
      <SettingsUnsavedBar
        dirty={dirty}
        saving={saving}
        onUndo={() => setDraft(saved ?? [])}
        onSave={() => void save()}
        saveLabel={t("agent.shadowExcludes.save")}
      />
    </div>
  );
}
