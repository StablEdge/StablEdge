import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "../../../../shared/ui/icons";
import {
  useThemeStore,
  type ThemeMode,
  DEFAULT_FONT_SIZE,
  FONT_FAMILY_HARMONY,
  FONT_FAMILY_OPTIONS,
  availableFontFamilyOptions,
  platformBackdropStyles,
  resolveFontFamilyKey,
  type FontFamilyKey,
} from "../../../../stores/themeStore";
import { BACKDROP_STYLE_SOLID, type BackdropStyle } from "../../../../shared/theme/backdropStyle";
import {
  MOTION_PREFERENCES,
  MOTION_PREF_SYSTEM,
  type MotionPreference,
} from "../../../../shared/theme/motionPreference";
import { useSystemReducedMotion } from "../../../../shared/ui/motion/prefersReducedMotion";
import { FONT_SIZE_STEPS, useFontSizeLabel } from "../../../chat/wide-column/chatLayoutOptions";
import { FontSizeSampleBubble } from "../../../chat/wide-column/FontSizeSampleBubble";
import { useCustomFontStore } from "../../../../stores/customFontStore";
import { pickFilePaths } from "../../../../platform/dialog";
import { CommandError } from "../../../../platform/invoke";
import { CUSTOM_FONT_STACK, importCustomFontFile } from "../../../../shared/theme/customFont";
import { useUiPreferences } from "../../../../stores/uiPreferencesStore";
import {
  PREF_KEY_HIDE_SHORTCUT_BEHAVIOR,
  hideShortcutText,
  resolveHideShortcutBehavior,
  type HideShortcutBehavior,
} from "../../../../components/chrome/hideShortcut";
import { changeLocale, getLocale } from "../../../../i18n";
import { readUiLocalePref } from "../../../../i18n/detectLocale";
import {
  LOCALE_PREF_SYSTEM,
  PREF_KEY_UI_LOCALE,
  UI_LOCALE_OPTIONS,
  type UiLocalePref,
} from "../../../../i18n/constants";
import { localeMenuLabel } from "../../../../i18n/localeLabel";
import {
  SettingsActionButton,
  SettingsSection,
  SettingsSelectRow,
  SettingsTabLayout,
  SettingsToggleRow,
} from "../../ui/SettingsRows";
import { SettingsSliderRow } from "../../ui/SettingsSliderRow";
import { SettingsLearnMore } from "../../ui/SettingsLearnMore";
import { isFontStackInstalled } from "./fontAvailability";
import { useThemeOverrideHint } from "../theme/ThemeOverrideHint";

const FONT_SIZE_SLIDER_STEPS = FONT_SIZE_STEPS.map((value) => ({ value }));

/** 字体下拉里自定义字体家族那一项的值；预设字体的 key 不会和它重名。 */
const CUSTOM_FONT_VALUE = "custom-file";

/**
 * 通用 › 语言与外观：界面语言、外观、低图形、动效、窗口背景、字号与字体。
 * macOS：窗口背景多一档液态玻璃、不提供系统里没有的字体（mac 分支，见 themeStore）。
 *
 * 语言、外观和预设字体落在渲染进程本地偏好。自定义字体文件由宿主复制进当前账号的目录，
 * 启用记录也只记在当前账号名下。
 *
 * 原「通用」是一个无标题的大小节，现在按设计稿拆成「语言与外观」「对话」两页，Ctrl+H
 * 一行挪到「窗口与启动」（`HideShortcutRow`）。页标题由设置页顶部的面包屑给出。
 */
export function GeneralAppearancePage() {
  const { t } = useTranslation("settings");
  const [fontError, setFontError] = useState<string | null>(null);
  const [importingFont, setImportingFont] = useState(false);
  const setPref = useUiPreferences((s) => s.set);
  const prefLocale = useUiPreferences((s) => s.values[PREF_KEY_UI_LOCALE]);
  const currentPref = readUiLocalePref(prefLocale);
  const mode = useThemeStore((s) => s.mode);
  const setMode = useThemeStore((s) => s.setMode);
  const fontSize = useThemeStore((s) => s.fontSize);
  const fontSizeLabel = useFontSizeLabel();
  const fontFamily = useThemeStore((s) => s.fontFamily);
  const customFontLabel = useCustomFontStore((s) => s.label);
  const customFontActive = useCustomFontStore((s) => s.active) && customFontLabel !== "";
  const activateCustomFont = useCustomFontStore((s) => s.activate);
  const deactivateCustomFont = useCustomFontStore((s) => s.deactivate);
  const setFontSize = useThemeStore((s) => s.setFontSize);
  const setFontFamily = useThemeStore((s) => s.setFontFamily);
  const lowGraphics = useThemeStore((s) => s.lowGraphics);
  const setLowGraphics = useThemeStore((s) => s.setLowGraphics);
  const motionPreference = useThemeStore((s) => s.motionPreference);
  const setMotionPreference = useThemeStore((s) => s.setMotionPreference);
  const systemReducedMotion = useSystemReducedMotion();
  const backdropStyle = useThemeStore((s) => s.backdropStyle);
  const setBackdropStyle = useThemeStore((s) => s.setBackdropStyle);
  // Win10 专版宿主固定关闭系统背板（返回 `disabled`），窗口本来就不透明，不提供这一项。
  const backdropHidden = useThemeStore((s) => s.nativeBackdropDisabled);
  // 用户主题接管了窗口背景 / 字体时，对应行下方提示「由主题决定」。
  const backdropThemeHint = useThemeOverrideHint("backdrop");
  const fontThemeHint = useThemeOverrideHint("font");

  const addFontFile = async () => {
    setFontError(null);
    const picked = await pickFilePaths({
      title: t("general.font.add"),
      filters: [
        {
          name: t("general.font.fileFilter"),
          extensions: ["ttf", "otf", "ttc", "woff", "woff2"],
        },
      ],
    });
    if (!picked || picked.length === 0) return;
    setImportingFont(true);
    try {
      activateCustomFont(await importCustomFontFile(picked));
    } catch (error) {
      setFontError(error instanceof CommandError ? error.message : t("general.font.addFailed"));
    } finally {
      setImportingFont(false);
    }
  };
  // 没装的预设字体仍可选（装好后自动生效），只在名字后面标「未安装」；自带的 HarmonyOS Sans 标「内置」。
  const fontBadge = (key: FontFamilyKey, stack: string) =>
    key === FONT_FAMILY_HARMONY
      ? t("general.font.builtIn")
      : isFontStackInstalled(stack)
        ? undefined
        : t("general.font.notInstalled");
  // 12-01：「没装的字体也能选」只在选中的预设字体确实没装时才说。
  const selectedPreset = FONT_FAMILY_OPTIONS.find(
    (opt) => opt.key === resolveFontFamilyKey(fontFamily),
  );
  const selectedFontMissing =
    !customFontActive &&
    selectedPreset !== undefined &&
    selectedPreset.key !== FONT_FAMILY_HARMONY &&
    !isFontStackInstalled(selectedPreset.value);

  const languageHint =
    currentPref === LOCALE_PREF_SYSTEM
      ? t("general.language.systemHint", {
          locale: t(`general.language.option.${getLocale()}`),
        })
      : undefined;

  return (
    <SettingsTabLayout>
      <SettingsSection>
        <SettingsSelectRow
          title={t("general.language.title")}
          hint={languageHint}
          value={currentPref}
          options={UI_LOCALE_OPTIONS.map((pref) => {
            const label = t(`general.language.option.${pref}`);
            // 本机画不出这种语言的文字时退回英文名（跟随系统那一项是界面语言，不用换）。
            return {
              value: pref,
              label: pref === LOCALE_PREF_SYSTEM ? label : localeMenuLabel(pref, label),
            };
          })}
          onChange={(pref) => {
            if (pref !== currentPref) void changeLocale(pref as UiLocalePref, setPref);
          }}
        />
        <SettingsSelectRow
          title={t("general.theme.title")}
          value={mode}
          options={[
            { value: "system" as ThemeMode, label: t("general.theme.system.label") },
            { value: "light" as ThemeMode, label: t("general.theme.light.label") },
            { value: "dark" as ThemeMode, label: t("general.theme.dark.label") },
          ]}
          onChange={setMode}
        />
        <SettingsToggleRow
          title={t("general.lowGraphics.title")}
          description={t("general.lowGraphics.desc")}
          checked={lowGraphics}
          onChange={setLowGraphics}
        />
        <SettingsSelectRow
          title={t("general.motion.title")}
          description={
            <SettingsLearnMore title={t("general.motion.title")}>
              {t("general.motion.descDetail")}
            </SettingsLearnMore>
          }
          hint={
            systemReducedMotion && motionPreference === MOTION_PREF_SYSTEM
              ? t("general.motion.systemOffHint")
              : undefined
          }
          value={motionPreference}
          options={MOTION_PREFERENCES.map((pref) => ({
            value: pref as MotionPreference,
            label: t(`general.motion.${pref}`),
          }))}
          onChange={setMotionPreference}
        />
        {!backdropHidden && (
          <SettingsSelectRow
            title={t("general.backdrop.title")}
            hint={lowGraphics ? t("general.backdrop.lowGraphicsHint") : backdropThemeHint}
            disabled={lowGraphics}
            value={lowGraphics ? BACKDROP_STYLE_SOLID : backdropStyle}
            options={platformBackdropStyles().map((style) => ({
              value: style as BackdropStyle,
              label: t(`general.backdrop.${style}`),
            }))}
            onChange={setBackdropStyle}
          />
        )}
        <SettingsSliderRow
          title={t("general.font.sizeLabel")}
          steps={FONT_SIZE_SLIDER_STEPS}
          value={fontSize}
          onChange={setFontSize}
          defaultValue={DEFAULT_FONT_SIZE}
          defaultMark={fontSizeLabel.defaultMark}
          formatValue={fontSizeLabel}
          ends={fontSizeLabel.ends}
          commitOnRelease
          bubble={(size) => <FontSizeSampleBubble size={size} />}
        />
        <SettingsSelectRow
          title={t("general.font.familyLabel")}
          description={selectedFontMissing ? t("general.font.notInstalledHint") : undefined}
          hint={fontError ?? fontThemeHint}
          value={customFontActive ? CUSTOM_FONT_VALUE : resolveFontFamilyKey(fontFamily)}
          options={[
            ...availableFontFamilyOptions().map((opt) => ({
              value: opt.key as FontFamilyKey | typeof CUSTOM_FONT_VALUE,
              label: t(`general.fontFamily.${opt.key}`),
              badge: fontBadge(opt.key, opt.value),
              fontFamily: opt.value,
            })),
            ...(customFontLabel
              ? [
                  {
                    value: CUSTOM_FONT_VALUE as FontFamilyKey | typeof CUSTOM_FONT_VALUE,
                    label: customFontLabel,
                    badge: t("general.font.customType"),
                    fontFamily: CUSTOM_FONT_STACK,
                  },
                ]
              : []),
          ]}
          onChange={(next) => {
            if (next === CUSTOM_FONT_VALUE) {
              activateCustomFont(customFontLabel);
              return;
            }
            deactivateCustomFont();
            setFontFamily(next);
          }}
          trailing={
            <SettingsActionButton
              inline
              disabled={importingFont}
              onClick={() => void addFontFile()}
            >
              <Plus size={14} aria-hidden />
              {t("general.font.add")}
            </SettingsActionButton>
          }
        />
      </SettingsSection>
    </SettingsTabLayout>
  );
}

/** Ctrl+H 的作用：放在「通用 › 窗口与启动」，和开机启动、关闭主窗口时同一节。 */
export function HideShortcutRow() {
  const { t } = useTranslation("settings");
  const setPref = useUiPreferences((s) => s.set);
  const { t: tShell } = useTranslation("shell");
  // Windows Ctrl+H / macOS ⌃⌘H：快捷键文案按平台取（shell 命名空间）。
  const hideShortcutKey = hideShortcutText(tShell);
  const hideShortcutBehavior = useUiPreferences((s) => resolveHideShortcutBehavior(s.values));
  return (
    <SettingsSelectRow
      title={t("general.hideShortcut.title", { shortcut: hideShortcutKey })}
      description={t("general.hideShortcut.desc", { shortcut: hideShortcutKey })}
      value={hideShortcutBehavior}
      options={[
        { value: "ask" as HideShortcutBehavior, label: t("general.hideShortcut.ask") },
        {
          value: "minimize" as HideShortcutBehavior,
          label: t("general.hideShortcut.minimize"),
        },
        { value: "clean" as HideShortcutBehavior, label: t("general.hideShortcut.clean") },
      ]}
      onChange={(next) => setPref(PREF_KEY_HIDE_SHORTCUT_BEHAVIOR, next)}
    />
  );
}
