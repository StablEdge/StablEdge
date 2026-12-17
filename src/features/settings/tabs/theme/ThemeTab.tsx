/**
 * 通用 › 主题：当前主题、已导入的主题（应用 / 导出 / 删除）、示例主题、登录页与启动画面、
 * 让 Agent 做主题、导入与恢复官方，以及按 token 分组折叠的主题编辑器（只读一期）。
 *
 * 明暗模式仍在「语言与外观」（`general.theme.title`），这一页只管明暗各自长什么样。
 * 主题真相在宿主；页面只读 `useUserThemeStore`，操作都走 `features/theme/actions`。
 * 示例主题由宿主在列主题库时种入（source = sample）；「用对话制作主题」见 `startThemeChat`。
 */
import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { pickFilePaths } from "../../../../platform/dialog";
import { MessageSquarePlus, RotateCcw, Upload } from "../../../../shared/ui/icons";
import { refreshThemeLibrary, resetTheme } from "../../../theme/actions/themeActions";
import { useThemeImportStore } from "../../../theme/store/themeImportStore";
import { useUserThemeStore } from "../../../theme/store/userThemeStore";
import { pickLocalizedText } from "../../../theme/themeText";
import {
  SettingsActionButton,
  SettingsControlRow,
  SettingsSection,
  SettingsStatusLine,
  SettingsTabLayout,
} from "../../ui/SettingsRows";
import { useSettingsHost } from "../../settingsHostContext";
import { LoginSplashRow } from "./LoginSplashRow";
import { startThemeChat } from "./startThemeChat";
import { ThemeLibraryList } from "./ThemeLibraryList";
import { ThemeTokenEditor } from "./ThemeTokenEditor";

const THEME_PACKAGE_EXTENSIONS = ["sdt"];
const ICON_SIZE = 12;

function SlotNote({ children }: { children: ReactNode }) {
  return <p className="px-4 py-3.5 text-caption text-fg-muted">{children}</p>;
}

function CurrentThemeSection() {
  const { t, i18n } = useTranslation("settings");
  const payload = useUserThemeStore((s) => s.payload);
  const loaded = useUserThemeStore((s) => s.loaded);
  const busy = useUserThemeStore((s) => s.busy);
  const manifest = payload?.manifest;
  const name = manifest
    ? pickLocalizedText(manifest.name, i18n.language, t("theme.unnamed"))
    : t("theme.current.official");
  const description = manifest
    ? pickLocalizedText(manifest.description, i18n.language)
    : t("theme.current.officialDesc");

  const importPackage = async () => {
    const picked = await pickFilePaths({
      title: t("theme.actions.import"),
      filters: [{ name: t("theme.actions.importFilter"), extensions: THEME_PACKAGE_EXTENSIONS }],
    });
    if (picked && picked.length > 0) useThemeImportStore.getState().enqueue(picked);
  };

  return (
    <SettingsSection title={t("theme.current.title")}>
      <SettingsControlRow
        title={loaded ? name : t("theme.current.loading")}
        description={description || undefined}
      >
        <SettingsActionButton
          disabled={!payload || busy !== null}
          onClick={() => void resetTheme()}
        >
          <RotateCcw size={ICON_SIZE} />
          {t("theme.actions.reset")}
        </SettingsActionButton>
      </SettingsControlRow>
      <SettingsControlRow
        title={t("theme.actions.import")}
        description={t("theme.actions.importDesc")}
      >
        <SettingsActionButton onClick={() => void importPackage()}>
          <Upload size={ICON_SIZE} />
          {t("theme.actions.importButton")}
        </SettingsActionButton>
      </SettingsControlRow>
    </SettingsSection>
  );
}

export function ThemeTab() {
  const { t, i18n } = useTranslation("settings");
  const host = useSettingsHost();
  const payload = useUserThemeStore((s) => s.payload);
  const library = useUserThemeStore((s) => s.library);
  const error = useUserThemeStore((s) => s.error);
  const activeId = payload?.themeId ?? null;
  const imported = library.filter((theme) => theme.source !== "sample");
  const samples = library.filter((theme) => theme.source === "sample");

  // 进页面读一次主题库；别的窗口换了主题（payload 变了）也重读，「当前」标记跟着走。
  useEffect(() => {
    void refreshThemeLibrary();
  }, [activeId]);

  return (
    <SettingsTabLayout>
      <CurrentThemeSection />
      <SettingsStatusLine message={error} tone="error" />

      <SettingsSection title={t("theme.imported.title")}>
        <ThemeLibraryList
          themes={imported}
          activeId={activeId}
          emptyText={t("theme.imported.empty")}
        />
      </SettingsSection>

      <SettingsSection title={t("theme.samples.title")}>
        {samples.length > 0 ? (
          <ThemeLibraryList
            themes={samples}
            activeId={activeId}
            emptyText={t("theme.samples.empty")}
            deletable={false}
          />
        ) : (
          <SlotNote>{t("theme.samples.empty")}</SlotNote>
        )}
      </SettingsSection>

      <SettingsSection title={t("theme.loginSplash.title")}>
        <LoginSplashRow library={imported} activeId={activeId} />
      </SettingsSection>

      <SettingsSection title={t("theme.agentCreate.title")}>
        <SettingsControlRow title={t("theme.agentCreate.desc")}>
          <SettingsActionButton
            onClick={() =>
              void startThemeChat({
                locale: i18n.language,
                fallbackPrompt: t("theme.agentCreate.fallbackPrompt"),
                showChat: host.showChat,
              })
            }
          >
            <MessageSquarePlus size={ICON_SIZE} />
            {t("theme.agentCreate.button")}
          </SettingsActionButton>
        </SettingsControlRow>
      </SettingsSection>

      <SettingsSection title={t("theme.editor.title")} description={t("theme.editor.desc")}>
        <ThemeTokenEditor tokens={payload?.manifest.tokens} />
      </SettingsSection>
    </SettingsTabLayout>
  );
}
