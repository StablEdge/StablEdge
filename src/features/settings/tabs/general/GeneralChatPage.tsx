import { useTranslation } from "react-i18next";
import { useThemeStore } from "../../../../stores/themeStore";
import { useChatLayoutOptions } from "../../../chat/wide-column/chatLayoutOptions";
import { chatFontFamilyStack } from "../../../chat/wide-column/useChatTypography";
import { useUiPreferences } from "../../../../stores/uiPreferencesStore";
import { PREF_KEY_CHAT_PIN_SENT_AFTER_DONE } from "../../../../components/Layout/layoutPrefs";
import {
  SettingsSection,
  SettingsSelectRow,
  SettingsTabLayout,
  SettingsToggleRow,
} from "../../ui/SettingsRows";
import { ChatColumnWidthRows } from "./ChatColumnWidthRows";
import { ArtifactDisplaySettings } from "./ArtifactDisplaySettings";
import { ExampleCardSettings } from "./ExampleCardSettings";
import { VoiceDictationSettings } from "../../../voice-dictation/VoiceDictationSettings";
import { isFontStackInstalled } from "./fontAvailability";
import { useExpandProcessFolds } from "../../../chat/turn-fold/useExpandProcessFolds";

/**
 * 通用 › 对话：产物展示、新对话示例卡、对话布局（对话区宽度含自定义宽度、对话字体）、
 * 悬浮发送气泡、语音听写。11-18 从 GeneralTab.tsx 拆出。
 * 12-01：「发送与回复」只有一行，并进「对话布局」，不再单独成节。
 * 「自动同步外部文件改动」和对话无关，0.4.6 挪到「系统与插件 › 打开方式 › 文件树」。
 */
export function GeneralChatPage() {
  const { t } = useTranslation("settings");
  const setPref = useUiPreferences((s) => s.set);
  // 对话区宽度、对话字体与顶部栏布局下拉的「对话布局」分区同源：同一个 store、同一份选项。
  // 分区里的字号就是「语言与外观」里的「字体大小」。
  // 对话区宽度的两行（档位 + 自定义像素）见 ChatColumnWidthRows。
  const chatLayoutOptions = useChatLayoutOptions();
  const chatFontFamily = useThemeStore((s) => s.chatFontFamily);
  const themeActions = useThemeStore.getState();
  // 和「语言与外观 › 字体」一样：整栏字体都没装的档位标「未安装」，仍可选。
  const fontOptions = chatLayoutOptions.fontFamily.map((option) =>
    isFontStackInstalled(chatFontFamilyStack(option.value))
      ? option
      : { ...option, badge: t("general.font.notInstalled") },
  );
  const someFontMissing = fontOptions.some((option) => "badge" in option);
  const pinSentAfterDone =
    useUiPreferences((s) => s.values[PREF_KEY_CHAT_PIN_SENT_AFTER_DONE]) !== "0";
  const [expandProcess, setExpandProcess] = useExpandProcessFolds();

  return (
    <SettingsTabLayout>
      <ArtifactDisplaySettings />
      <ExampleCardSettings />
      <SettingsSection title={t("general.chat.layout.title")}>
        <ChatColumnWidthRows />
        <SettingsSelectRow
          title={t("general.chatFontFamily.title")}
          hint={someFontMissing ? t("general.font.notInstalledHint") : undefined}
          value={chatFontFamily}
          options={fontOptions}
          onChange={themeActions.setChatFontFamily}
        />
        <SettingsToggleRow
          title={t("general.chat.expandProcess.title")}
          description={t("general.chat.expandProcess.desc")}
          checked={expandProcess}
          onChange={setExpandProcess}
        />
        <SettingsToggleRow
          title={t("general.chat.pinSentAfterDone.title")}
          description={t("general.chat.pinSentAfterDone.desc")}
          checked={pinSentAfterDone}
          onChange={(next) => setPref(PREF_KEY_CHAT_PIN_SENT_AFTER_DONE, next ? "1" : "0")}
        />
      </SettingsSection>
      <VoiceDictationSettings />
    </SettingsTabLayout>
  );
}
