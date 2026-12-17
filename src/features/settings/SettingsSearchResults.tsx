import type { KeyboardEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { settingsHitPath, type SettingsSearchHit } from "./settingsSearch";

/** 把命中的子串包成 <mark>，大小写不敏感。 */
function highlight(text: string, query: string): ReactNode {
  const needle = query.trim().toLowerCase();
  if (!needle) return text;
  const parts: ReactNode[] = [];
  const lower = text.toLowerCase();
  let from = 0;
  let index = lower.indexOf(needle, from);
  while (index >= 0) {
    if (index > from) parts.push(text.slice(from, index));
    parts.push(
      <mark key={index} className="rounded-sm bg-brand-soft text-brand">
        {text.slice(index, index + needle.length)}
      </mark>,
    );
    from = index + needle.length;
    index = lower.indexOf(needle, from);
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

function moveResultFocus(event: KeyboardEvent<HTMLElement>, step: number) {
  const items = Array.from(document.querySelectorAll<HTMLElement>("[data-settings-result]"));
  const index = items.indexOf(event.currentTarget);
  event.preventDefault();
  if (index + step < 0) {
    document.querySelector<HTMLInputElement>("input[type=search]")?.focus();
    return;
  }
  items[Math.min(items.length - 1, index + step)]?.focus();
}

/** 右侧内容区里的搜索结果：「标题」+「分组 › 页」，点击跳过去并高亮那一行。 */
export function SettingsSearchResults({
  query,
  hits,
  onOpen,
}: {
  query: string;
  hits: readonly SettingsSearchHit[];
  onOpen: (hit: SettingsSearchHit) => void;
}) {
  const { t } = useTranslation("settings");
  return (
    <div>
      <div className="mb-4">
        <h3 className="text-subtitle font-semibold text-fg">
          {t("search.resultsTitle", { query: query.trim() })}
        </h3>
        <p className="mt-0.5 text-caption text-fg-muted">
          {t("search.resultsCount", { count: hits.length })}
        </p>
      </div>
      {hits.length === 0 ? (
        <p className="py-6 text-center text-caption text-fg-muted">{t("search.empty")}</p>
      ) : (
        <ul className="space-y-1" aria-label={t("search.resultsLabel")}>
          {hits.map((hit) => (
            <li key={hit.key}>
              <button
                type="button"
                data-settings-result
                onClick={() => onOpen(hit)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown") moveResultFocus(event, 1);
                  else if (event.key === "ArrowUp") moveResultFocus(event, -1);
                }}
                className="flex w-full flex-col gap-0.5 rounded-chat-block bg-chat-block px-3 py-2.5 text-left transition-colors hover:bg-chat-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
              >
                <span className="text-body font-medium text-fg">{highlight(hit.title, query)}</span>
                <span className="text-caption text-fg-muted">{settingsHitPath(hit)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
