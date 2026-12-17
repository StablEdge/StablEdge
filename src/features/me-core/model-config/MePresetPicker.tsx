import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Search } from "../../../shared/ui/icons";
import { ME_HINT, ME_INPUT } from "./meConfigStyles";
import { ME_PRESET_SECTIONS, type MeLocalService, type MePreset } from "./mePresetTypes";
import { ProviderLogo } from "./providerLogos";

/**
 * 「添加模型服务商」：按分组排的两列行（无边框，悬停才有底色），顶上一个搜索框。
 * 副标题优先级：本机检测到在运行 >「已添加」> 预设自己的副标题。
 */
export function MePresetPicker({
  presets,
  localServices,
  addedPresets,
  onPick,
}: {
  presets: MePreset[];
  localServices: MeLocalService[];
  addedPresets: ReadonlySet<string>;
  onPick: (preset: MePreset) => void;
}) {
  const { t } = useTranslation("settings");
  const [query, setQuery] = useState("");
  const running = useMemo(
    () => new Set(localServices.filter((item) => item.running).map((item) => item.preset_id)),
    [localServices],
  );
  const needle = query.trim().toLowerCase();
  const visible = presets.filter(
    (preset) =>
      !needle ||
      preset.label.toLowerCase().includes(needle) ||
      preset.id.includes(needle) ||
      (preset.subtitle ?? "").toLowerCase().includes(needle),
  );
  const subtitleOf = (preset: MePreset) => {
    if (running.has(preset.id)) return t("meCore.cfg.pick.running");
    if (addedPresets.has(preset.id)) return t("meCore.cfg.pick.added");
    return preset.subtitle ?? "";
  };

  return (
    <>
      <div className="relative">
        <Search
          size={16}
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-subtle"
        />
        <input
          className={`${ME_INPUT} pl-9`}
          placeholder={t("meCore.cfg.pick.search")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          autoFocus
        />
      </div>
      {ME_PRESET_SECTIONS.map((section) => {
        const items = visible
          .filter((preset) => section.groups.includes(preset.group))
          .sort(
            (a, b) =>
              section.groups.indexOf(a.group) - section.groups.indexOf(b.group) ||
              a.order - b.order,
          );
        if (!items.length) return null;
        return (
          <section key={section.key} className="flex flex-col gap-2">
            <h3 className={ME_HINT}>{t(`meCore.cfg.pick.section.${section.key}`)}</h3>
            <div className="grid grid-cols-2 gap-x-2">
              {items.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="flex h-12 min-w-0 items-center gap-3 rounded-lg px-2 text-left transition-colors hover:bg-chat-inset"
                  onClick={() => onPick(preset)}
                  data-testid={`me-preset-${preset.id}`}
                >
                  <ProviderLogo logo={preset.logo} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium text-fg">
                      {preset.label}
                    </span>
                    <span className="block truncate text-caption text-fg-subtle">
                      {subtitleOf(preset)}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        );
      })}
      {!visible.length ? <p className={ME_HINT}>{t("meCore.cfg.pick.noMatch")}</p> : null}
    </>
  );
}
