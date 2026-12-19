import { useTranslation } from "react-i18next";
import {
  PREF_KEY_EXAMPLES_MORE,
  PREF_KEY_EXAMPLES_PLUGINS,
  PREF_KEY_EXAMPLES_SHOW,
  PREF_KEY_EXAMPLES_TODO,
  restoreHiddenExampleCards,
  setExampleTogglePref,
  useExampleTogglePref,
  useHiddenExampleCards,
} from "../../../chat/example-prompts/examplePrefs";
import { EXAMPLE_PLUGIN_CARDS_ENTRY, hostHasEntry } from "../../hostPages";
import {
  SettingsActionButton,
  SettingsControlRow,
  SettingsSection,
  SettingsToggleRow,
} from "../../ui/SettingsRows";
import { ExamplePluginToggles } from "./ExamplePluginToggles";

/** 子项挂在总开关下面，缩进一级；总开关关掉时变灰不可点（和「产物展示」一致）。 */
const SUB_GROUP_CLASS = "divide-y divide-chat-divider pl-6";
const SUB_GROUP_DISABLED_CLASS = "opacity-60";

/**
 * 通用 › 对话 ›「新对话示例卡」（方案 §4.4）：总开关、显示更多示例、待办卡、插件卡（含逐个插件）、
 * 已隐藏的卡片。不开放插件的系统上不画插件卡那两行（登记在 `settings/hostPages.ts`）。
 */
export function ExampleCardSettings() {
  const { t } = useTranslation("settings");
  const show = useExampleTogglePref(PREF_KEY_EXAMPLES_SHOW);
  const more = useExampleTogglePref(PREF_KEY_EXAMPLES_MORE);
  const todo = useExampleTogglePref(PREF_KEY_EXAMPLES_TODO);
  const plugins = useExampleTogglePref(PREF_KEY_EXAMPLES_PLUGINS);
  const hiddenCount = useHiddenExampleCards().size;
  const pluginRows = hostHasEntry(EXAMPLE_PLUGIN_CARDS_ENTRY);

  return (
    <SettingsSection title={t("general.chat.examples.title")}>
      <SettingsToggleRow
        title={t("general.chat.examples.show.title")}
        checked={show}
        onChange={(next) => setExampleTogglePref(PREF_KEY_EXAMPLES_SHOW, next)}
      />
      <div
        data-testid="example-card-sub-rows"
        aria-disabled={!show}
        className={`${SUB_GROUP_CLASS} ${show ? "" : SUB_GROUP_DISABLED_CLASS}`}
      >
        <SettingsToggleRow
          title={t("general.chat.examples.more.title")}
          checked={more}
          disabled={!show}
          onChange={(next) => setExampleTogglePref(PREF_KEY_EXAMPLES_MORE, next)}
        />
        <SettingsToggleRow
          title={t("general.chat.examples.todo.title")}
          description={t("general.chat.examples.todo.desc")}
          checked={todo}
          disabled={!show}
          onChange={(next) => setExampleTogglePref(PREF_KEY_EXAMPLES_TODO, next)}
        />
        {pluginRows && (
          <SettingsToggleRow
            title={t("general.chat.examples.plugins.title")}
            description={t("general.chat.examples.plugins.desc")}
            checked={plugins}
            disabled={!show}
            onChange={(next) => setExampleTogglePref(PREF_KEY_EXAMPLES_PLUGINS, next)}
          />
        )}
        {pluginRows && (
          <div
            data-testid="example-plugin-rows"
            aria-disabled={!show || !plugins}
            className={`${SUB_GROUP_CLASS} ${show && !plugins ? SUB_GROUP_DISABLED_CLASS : ""}`}
          >
            <ExamplePluginToggles disabled={!show || !plugins} />
          </div>
        )}
        <SettingsControlRow
          title={t("general.chat.examples.hidden.title")}
          description={t("general.chat.examples.hidden.desc", { count: hiddenCount })}
        >
          <SettingsActionButton
            onClick={restoreHiddenExampleCards}
            disabled={!show || hiddenCount === 0}
          >
            {t("general.chat.examples.hidden.restore")}
          </SettingsActionButton>
        </SettingsControlRow>
      </div>
    </SettingsSection>
  );
}
