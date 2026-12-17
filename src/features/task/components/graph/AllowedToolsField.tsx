/**
 * agent 节点的工具白名单：从清单里勾，而不是手写。
 *
 * 手写的老问题是"错了也不响"：白名单是**按名字**匹配的，名字打错、或者写了个已经改名的
 * 工具，保存不报错、加载不报错，只是那一条永不命中——到点无人值守跑的时候工具被静默拒掉，
 * 现场只留下一句"不在预声明的权限范围内"。而且没人记得住有哪些名字可写。
 *
 * 清单来自 sidecar 实际 bind 给模型的那份工具表（`toolCatalogStore`），所以它不会和后端
 * 分叉。仍保留手填入口：清单是"当前版本装着的工具"，插件带来的名字、或比这版更新的工具
 * 名不在里面，没有兜底就等于把这些用法一刀切掉。
 */
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, RefreshCw } from "../../../../shared/ui/icons";
import { useToolLabel } from "../../../../entities/tool-label";
import { type AllowlistToolOption, useToolCatalogStore } from "../../../../stores/toolCatalogStore";
import { INPUT_CLASS, LABEL_CLASS } from "../fieldStyles";

/** 档位由低到高；下标即"覆盖力"，用于判断某个基线是否已被当前档包含。 */
const PROFILE_RANK = ["read-only", "workspace-write", "full"] as const;

function coversBaseline(profile: string, baseline: string | null | undefined): boolean {
  if (profile === "full") return true;
  if (!baseline) return false;
  const current = PROFILE_RANK.indexOf(profile as (typeof PROFILE_RANK)[number]);
  const needed = PROFILE_RANK.indexOf(baseline as (typeof PROFILE_RANK)[number]);
  return current >= 0 && needed >= 0 && current >= needed;
}

function matchesQuery(option: AllowlistToolOption, label: string, query: string): boolean {
  if (!query) return true;
  const needle = query.toLowerCase();
  return (
    label.toLowerCase().includes(needle) ||
    option.name.toLowerCase().includes(needle) ||
    option.tool.toLowerCase().includes(needle)
  );
}

export function AllowedToolsField({
  selected,
  profile,
  onChange,
}: {
  selected: string[];
  /** 当前无人值守权限档：用来标出"这一条本档已经含了，勾不勾都一样"。 */
  profile: string;
  onChange: (names: string[]) => void;
}) {
  const { t } = useTranslation("tasks");
  const toolName = useToolLabel();
  const options = useToolCatalogStore((state) => state.options);
  const loading = useToolCatalogStore((state) => state.loading);
  const error = useToolCatalogStore((state) => state.error);
  const load = useToolCatalogStore((state) => state.load);
  const [query, setQuery] = useState("");
  const [custom, setCustom] = useState("");

  useEffect(() => {
    void load();
  }, [load]);

  const selectedSet = useMemo(() => new Set(selected), [selected]);

  /** 清单里没有的已选名字：可能是插件工具、更新版本的工具，也可能当年就打错了。 */
  const strays = useMemo(() => {
    const known = new Set(options.map((option) => option.name));
    return selected.filter((name) => !known.has(name));
  }, [options, selected]);

  const groups = useMemo(() => {
    const visible = options.filter((option) => matchesQuery(option, toolName(option.name), query));
    const byTool = new Map<string, AllowlistToolOption[]>();
    for (const option of visible) {
      const bucket = byTool.get(option.tool);
      if (bucket) bucket.push(option);
      else byTool.set(option.tool, [option]);
    }
    return [...byTool.entries()];
  }, [options, query, toolName]);

  const toggle = (name: string) => {
    onChange(
      selectedSet.has(name) ? selected.filter((item) => item !== name) : [...selected, name],
    );
  };

  const addCustom = () => {
    const name = custom.trim();
    if (!name || selectedSet.has(name)) {
      setCustom("");
      return;
    }
    onChange([...selected, name]);
    setCustom("");
  };

  return (
    <div>
      <label className={LABEL_CLASS}>{t("form.allowedTools")}</label>
      <p className="mb-1 text-micro text-fg-subtle">{t("form.allowedToolsHint")}</p>

      {error ? (
        <div className="flex items-center gap-2 rounded-lg border border-line-strong px-3 py-2">
          <span className="flex-1 text-caption text-warning">{t("form.allowedToolsError")}</span>
          <button
            type="button"
            onClick={() => void load(true)}
            className="inline-flex items-center gap-1 text-caption text-fg-muted hover:text-fg"
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : undefined} />
            {t("form.allowedToolsRetry")}
          </button>
        </div>
      ) : (
        <>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("form.allowedToolsSearch")}
            spellCheck={false}
            className={`${INPUT_CLASS} mb-1`}
          />
          <div className="max-h-56 overflow-y-auto rounded-lg border border-line-strong px-2 py-1.5">
            {strays.map((name) => (
              <ToolRow
                key={`stray-${name}`}
                name={name}
                label={toolName(name)}
                note={t("form.allowedToolsUnknown")}
                noteTone="warning"
                checked
                onToggle={() => toggle(name)}
              />
            ))}
            {groups.map(([tool, items]) => {
              // 单体工具（没有细粒度名可选）不值得为它单起一行分组标题，把说明挪到那一行上。
              const solo = items.length === 1 && items[0].name === tool;
              return (
                <div key={tool} className="mb-1.5">
                  {!solo && (
                    <p className="truncate text-micro text-fg-subtle" title={tool}>
                      {toolName(tool) || tool}
                    </p>
                  )}
                  {items.map((option) => (
                    <ToolRow
                      key={option.name}
                      name={option.name}
                      label={toolName(option.name)}
                      note={
                        coversBaseline(profile, option.baseline)
                          ? t("form.allowedToolsBaseline")
                          : undefined
                      }
                      checked={selectedSet.has(option.name)}
                      onToggle={() => toggle(option.name)}
                    />
                  ))}
                </div>
              );
            })}
            {groups.length === 0 && (
              <p className="py-2 text-caption text-fg-subtle">
                {loading ? t("form.allowedToolsLoading") : t("form.allowedToolsEmpty")}
              </p>
            )}
          </div>
          <div className="mt-1 flex items-center gap-1">
            <input
              value={custom}
              onChange={(event) => setCustom(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                addCustom();
              }}
              placeholder={t("form.allowedToolsCustom")}
              spellCheck={false}
              className={`${INPUT_CLASS} flex-1 font-mono text-caption`}
            />
            <button
              type="button"
              onClick={addCustom}
              aria-label={t("form.allowedToolsCustomAdd")}
              title={t("form.allowedToolsCustomAdd")}
              className="rounded-lg border border-line-strong p-1.5 text-fg-muted hover:text-fg"
            >
              <Plus size={14} />
            </button>
          </div>
          <p className="mt-1 text-micro text-fg-subtle">
            {t("form.allowedToolsSelected", { count: selected.length })}
          </p>
        </>
      )}
    </div>
  );
}

function ToolRow({
  name,
  label,
  note,
  noteTone,
  checked,
  onToggle,
}: {
  name: string;
  /** 全局对照表里的显示名；查不到（插件工具、手填）时为空，退回显示 id。 */
  label: string;
  note?: string;
  noteTone?: "warning";
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 py-0.5" title={name}>
      <input type="checkbox" checked={checked} onChange={onToggle} className="shrink-0" />
      <span className={`text-caption text-fg ${label ? "" : "font-mono"}`}>{label || name}</span>
      {note && (
        <span
          className={`truncate text-micro ${noteTone === "warning" ? "text-warning" : "text-fg-subtle"}`}
        >
          {note}
        </span>
      )}
    </label>
  );
}
