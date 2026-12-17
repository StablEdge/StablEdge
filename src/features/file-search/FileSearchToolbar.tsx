import { forwardRef } from "react";
import { useTranslation } from "react-i18next";
import {
  CaseSensitive,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Regex,
  WholeWord,
} from "../../shared/ui/icons";

import {
  FIELD_BARE_INPUT_CLASS,
  FIELD_INPUT_CLASS,
  FIELD_SHELL_CLASS,
  iconToggleClass,
} from "../../shared/ui/fieldControlStyles";
import { FILE_SEARCH_MODE_CONTENT, FILE_SEARCH_MODE_FILES } from "./constants";
import type { FileSearchSlice } from "./fileSearchStore";

function OptionToggle({
  active,
  title,
  onClick,
  children,
}: {
  active: boolean;
  title: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      aria-pressed={active}
      className={iconToggleClass(active)}
    >
      {children}
    </button>
  );
}

/** 左侧折叠槽：与折叠按钮同宽，让替换行与查询框左边缘对齐。 */
const GUTTER_CLASS = "w-5 shrink-0";

interface FileSearchToolbarProps {
  view: FileSearchSlice;
  onPatch: (patch: Partial<FileSearchSlice>) => void;
  onSearch: () => void;
  onPreviewReplace: () => void;
}

/**
 * 文件栏宽度下的紧凑搜索表单。
 *
 * 匹配选项内嵌在查询框里（VS Code 同款），过滤条件收在 `⋯` 后面；「应用替换」
 * 不在这里——它属于替换预览列表，只有预览出来了才有意义。
 */
export const FileSearchToolbar = forwardRef<HTMLInputElement, FileSearchToolbarProps>(
  function FileSearchToolbar({ view, onPatch, onSearch, onPreviewReplace }, ref) {
    const { t } = useTranslation("workspace");
    const busy = view.searching || view.replacing;

    return (
      <div className="shrink-0 space-y-1 border-b border-line px-2 py-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onPatch({ replaceExpanded: !view.replaceExpanded })}
            title={t("fileSearch.toggleReplace")}
            aria-label={t("fileSearch.toggleReplace")}
            aria-expanded={view.replaceExpanded}
            className={`${GUTTER_CLASS} flex items-center justify-center self-stretch rounded text-fg-muted transition-colors hover:bg-surface-hover`}
          >
            {view.replaceExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
          <div className={FIELD_SHELL_CLASS}>
            <input
              ref={ref}
              value={view.query}
              onChange={(e) => onPatch({ query: e.target.value })}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                onSearch();
              }}
              placeholder={t("fileSearch.queryPlaceholder")}
              className={FIELD_BARE_INPUT_CLASS}
            />
            <OptionToggle
              active={view.caseSensitive}
              title={t("fileSearch.caseSensitive")}
              onClick={() => onPatch({ caseSensitive: !view.caseSensitive })}
            >
              <CaseSensitive size={13} />
            </OptionToggle>
            <OptionToggle
              active={view.wholeWord}
              title={t("fileSearch.wholeWord")}
              onClick={() => onPatch({ wholeWord: !view.wholeWord })}
            >
              <WholeWord size={13} />
            </OptionToggle>
            <OptionToggle
              active={view.regex}
              title={t("fileSearch.regex")}
              onClick={() => onPatch({ regex: !view.regex })}
            >
              <Regex size={13} />
            </OptionToggle>
          </div>
          <OptionToggle
            active={view.filtersExpanded}
            title={t("fileSearch.toggleFilters")}
            onClick={() => onPatch({ filtersExpanded: !view.filtersExpanded })}
          >
            <Ellipsis size={14} />
          </OptionToggle>
        </div>

        {view.replaceExpanded && (
          <div className="flex items-center gap-1">
            <span className={GUTTER_CLASS} aria-hidden="true" />
            <input
              value={view.replacement}
              onChange={(e) => onPatch({ replacement: e.target.value })}
              placeholder={t("fileSearch.replacePlaceholder")}
              className={FIELD_INPUT_CLASS}
            />
            <button
              type="button"
              onClick={onPreviewReplace}
              disabled={busy || !view.query.trim()}
              className="shrink-0 rounded-md border border-line px-2 py-1 text-caption text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-40"
            >
              {t("fileSearch.previewReplace")}
            </button>
          </div>
        )}

        {view.filtersExpanded && (
          <div className="flex flex-col gap-1 pt-0.5">
            <div className="flex items-center gap-1">
              <span className={GUTTER_CLASS} aria-hidden="true" />
              <input
                value={view.include}
                onChange={(e) => onPatch({ include: e.target.value })}
                placeholder={t("fileSearch.includePlaceholder")}
                className={FIELD_INPUT_CLASS}
              />
            </div>
            <div className="flex items-center gap-1">
              <span className={GUTTER_CLASS} aria-hidden="true" />
              <input
                value={view.exclude}
                onChange={(e) => onPatch({ exclude: e.target.value })}
                placeholder={t("fileSearch.excludePlaceholder")}
                className={FIELD_INPUT_CLASS}
              />
            </div>
            <div className="flex items-center gap-1">
              <span className={GUTTER_CLASS} aria-hidden="true" />
              <label className="flex cursor-pointer items-center gap-1.5 text-caption text-fg-secondary">
                <input
                  type="checkbox"
                  checked={view.mode === FILE_SEARCH_MODE_FILES}
                  onChange={(e) =>
                    onPatch({
                      mode: e.target.checked ? FILE_SEARCH_MODE_FILES : FILE_SEARCH_MODE_CONTENT,
                    })
                  }
                />
                {t("fileSearch.filesMode")}
              </label>
            </div>
          </div>
        )}
      </div>
    );
  },
);
