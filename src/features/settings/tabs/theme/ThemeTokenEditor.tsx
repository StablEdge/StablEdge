/**
 * 主题编辑器（只读一期）：按 token 分组折叠，列出当前主题在浅色 / 深色下各覆盖了什么，
 * 颜色带色块。没覆盖的项显示「默认」。改值与另存为新主题留给后续（Agent 生成 / 编辑器二期）。
 */
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ModeTokens } from "../../../../generated/commands";
import {
  USER_THEME_TOKENS,
  type UserThemeTokenGroup,
  type UserThemeTokenSpec,
} from "../../../../generated/userThemeTokens";
import { sanitizeTokenValue } from "../../../theme/runtime/themeTokenCss";
import {
  SettingsCollapsibleGroup,
  SettingsCollapsibleItem,
} from "../../ui/SettingsCollapsibleGroup";

type Mode = "light" | "dark";
const MODES: readonly Mode[] = ["light", "dark"];

function groupTokens(): Array<[UserThemeTokenGroup, UserThemeTokenSpec[]]> {
  const groups = new Map<UserThemeTokenGroup, UserThemeTokenSpec[]>();
  for (const spec of USER_THEME_TOKENS) {
    const list = groups.get(spec.group) ?? [];
    list.push(spec);
    groups.set(spec.group, list);
  }
  return [...groups.entries()];
}

function TokenValue({ spec, raw, mode }: { spec: UserThemeTokenSpec; raw: unknown; mode: Mode }) {
  const { t } = useTranslation("settings");
  const value = sanitizeTokenValue(spec, raw);
  const label = t(`theme.editor.mode.${mode}`);
  if (value === null) {
    return (
      <span className="truncate text-caption text-fg-subtle" title={label}>
        {t("theme.editor.default")}
      </span>
    );
  }
  return (
    <span className="flex min-w-0 items-center gap-1" title={`${label}: ${value}`}>
      {spec.kind === "color" ? (
        <span
          aria-hidden="true"
          className="h-3 w-3 shrink-0 rounded-chat-tag border border-line"
          style={{ background: value }}
        />
      ) : null}
      <span className="truncate font-mono text-caption text-fg-secondary">{value}</span>
    </span>
  );
}

export function ThemeTokenEditor({ tokens }: { tokens: ModeTokens | null | undefined }) {
  const { t } = useTranslation("settings");
  const groups = useMemo(groupTokens, []);
  const [expanded, setExpanded] = useState<UserThemeTokenGroup | null>(null);

  return (
    <>
      {groups.map(([group, specs]) => {
        const overridden = specs.filter((spec) =>
          MODES.some((mode) => sanitizeTokenValue(spec, tokens?.[mode]?.[spec.name]) !== null),
        ).length;
        const title = t(`theme.editor.group.${group}`, { defaultValue: group });
        return (
          <SettingsCollapsibleGroup
            key={group}
            title={title}
            expanded={expanded === group}
            onToggle={() => setExpanded((current) => (current === group ? null : group))}
            toggleLabel={title}
            control={
              <span className="block text-right text-caption text-fg-subtle">
                {t("theme.editor.overridden", { count: overridden, total: specs.length })}
              </span>
            }
          >
            {specs.map((spec) => (
              <SettingsCollapsibleItem
                key={spec.name}
                label={spec.name}
                control={
                  <span className="flex flex-col gap-0.5">
                    {MODES.map((mode) => (
                      <TokenValue
                        key={mode}
                        spec={spec}
                        raw={tokens?.[mode]?.[spec.name]}
                        mode={mode}
                      />
                    ))}
                  </span>
                }
              />
            ))}
          </SettingsCollapsibleGroup>
        );
      })}
    </>
  );
}
