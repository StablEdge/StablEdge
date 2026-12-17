/**
 * 「登录页与启动画面」行：设备级（登录前就要用），三种来源——官方、跟随当前主题、指定某个主题。
 * 铺到登录页与启动屏的是 `features/theme/login`，这里只读写设置。
 *
 * 来源按 `ui_login_theme_state`（只读设备级 source.json）显示，能区分「跟随」与「指定当前这个」；
 * 「跟随」的副本由宿主在换主题时自动刷新，这里不补调 set。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { LoginThemeSource, ThemeSummary } from "../../../../generated/commands";
import { logger } from "../../../../platform/log";
import { themeApi } from "../../../theme/api/themeApi";
import { themeErrorMessage } from "../../../theme/actions/themeActions";
import { pickLocalizedText } from "../../../theme/themeText";
import { SettingsSelectRow } from "../../ui/SettingsRows";

const OFFICIAL = "official";
const FOLLOW_ACTIVE = "followActive";
const THEME_PREFIX = "theme:";

function sourceToValue(source: LoginThemeSource): string {
  return typeof source === "string" ? source : `${THEME_PREFIX}${source.themeId}`;
}

function valueToSource(value: string): LoginThemeSource {
  if (value.startsWith(THEME_PREFIX)) return { themeId: value.slice(THEME_PREFIX.length) };
  return value === FOLLOW_ACTIVE ? FOLLOW_ACTIVE : OFFICIAL;
}

export function LoginSplashRow({
  library,
  activeId,
}: {
  library: ThemeSummary[];
  activeId: string | null;
}) {
  const { t, i18n } = useTranslation("settings");
  const [value, setValue] = useState<string>(OFFICIAL);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    themeApi
      .loginState()
      .then((state) => {
        if (alive) setValue(state ? sourceToValue(state.source) : OFFICIAL);
      })
      .catch((reason) => logger.warn("read login theme failed", reason));
    return () => {
      alive = false;
    };
    // 当前主题变了重读：别的窗口或登录页可能改过来源。
  }, [activeId]);

  const change = async (next: string) => {
    if (next === value || saving) return;
    setSaving(true);
    setError(null);
    try {
      if (next === OFFICIAL) {
        await themeApi.loginReset();
        setValue(OFFICIAL);
      } else {
        const state = await themeApi.loginSet(valueToSource(next));
        setValue(sourceToValue(state.source));
      }
    } catch (reason) {
      logger.warn("set login theme failed", reason);
      setError(themeErrorMessage(reason));
    } finally {
      setSaving(false);
    }
  };

  const options = [
    { value: OFFICIAL, label: t("theme.loginSplash.official") },
    { value: FOLLOW_ACTIVE, label: t("theme.loginSplash.followActive") },
    ...library.map((theme) => ({
      value: `${THEME_PREFIX}${theme.themeId}`,
      label: pickLocalizedText(theme.name, i18n.language, t("theme.unnamed")),
    })),
  ];
  if (!options.some((option) => option.value === value)) {
    options.push({ value, label: t("theme.loginSplash.missing") });
  }

  return (
    <SettingsSelectRow
      title={t("theme.loginSplash.source")}
      description={t("theme.loginSplash.desc")}
      hint={error}
      value={value}
      options={options}
      onChange={(next) => void change(next)}
      disabled={saving}
    />
  );
}
