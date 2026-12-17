import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "../../../../shared/ui/icons";
import type {
  MemoryAdminEntry,
  MemoryListFilter,
  MemoryListPage,
} from "../../../../generated/commands";
import {
  MEMORY_DEEP_MAX_ENTRIES_PER_SCOPE,
  MEMORY_DEEP_MAX_TOTAL_CHARS_PER_SCOPE,
} from "../../../../generated/memoryProtocol";
import { invokeCmd } from "../../../../platform/invoke";
import { CMD } from "../../../../platform/commands";
import { requireAccountScopeToken } from "../../../../platform/accountScope";
import { useWorkspaceStore } from "../../../../stores/workspaceStore";
import {
  SettingsActionButton,
  SettingsDropdown,
  SettingsSection,
  type SettingsOption,
} from "../../ui/SettingsRows";
import type { TransientInput } from "../../ui/useTransientMessage";
import { SettingsDescMore } from "../../ui/SettingsLearnMore";
import { MEMORY_SECTIONS } from "../../settingsSections";
import { useSettingsChanged } from "../../useSettingsChanged";
import { MemoryAddForm, type MemoryDraft } from "./MemoryAddForm";
import { MEMORY_INPUT_CLASS, MemoryEntryRow, type MemoryChangeInput } from "./MemoryEntryRow";
import { describeMemoryError } from "./memoryErrors";
import { EMPTY_BUDGET, budgetFull, charCount, usageKey, type DeepBudget } from "./memoryRules";

const PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 300;
/** 范围筛选与新增目标共用：`user` = 账号级，其余为工作区 uuid。 */
const USER_KEY = "user";
const ALL_KEY = "all";
/** 筛选行里的下拉宽度。 */
const DROPDOWN_CLASS = "w-36 shrink-0";

function scopeFilter(key: string): Pick<MemoryListFilter, "scope" | "workspaceUuid"> {
  if (key === ALL_KEY) return {};
  if (key === USER_KEY) return { scope: "user" };
  return { scope: "project", workspaceUuid: key };
}

function groupKey(item: MemoryAdminEntry): string {
  return item.entry.scope === "user" ? USER_KEY : (item.entry.workspace_uuid ?? "");
}

/**
 * 长期记忆管理：按账号级 / 各项目分组，每组分深刻记忆与经验记忆两栏；搜索同时匹配标题与正文。
 * 深刻记忆栏显示额度用量，可在两种之间升级 / 降级。更新与删除带读取时的修订号；
 * agent 同时改过则提示冲突并重新拉取。
 */
export function MemorySection({ onError }: { onError: (message: TransientInput) => void }) {
  const { t } = useTranslation("settings");
  const workspaces = useWorkspaceStore((s) => s.state?.workspaces);
  const [scopeKey, setScopeKey] = useState(ALL_KEY);
  const [keyword, setKeyword] = useState("");
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [page, setPage] = useState<MemoryListPage | null>(null);
  const [adding, setAdding] = useState(false);

  const names = useMemo(
    () => new Map((workspaces ?? []).map((ws) => [ws.uuid, ws.name])),
    [workspaces],
  );
  const groupLabel = (key: string) =>
    key === USER_KEY
      ? t("memoryPrompts.memory.scopeUser")
      : (names.get(key) ?? t("memoryPrompts.memory.unknownProject", { id: key.slice(0, 8) }));

  const budgets = useMemo(
    () =>
      new Map<string, DeepBudget>(
        (page?.deepUsage ?? []).map((usage) => [
          usageKey(usage),
          { entries: usage.entries, chars: usage.chars },
        ]),
      ),
    [page],
  );
  const budgetOf = (key: string) => budgets.get(key) ?? EMPTY_BUDGET;
  /** 修改某条时，额度里要去掉它自己。 */
  const budgetExcluding = (item: MemoryAdminEntry): DeepBudget => {
    const used = budgetOf(groupKey(item));
    return item.entry.kind === "deep"
      ? { entries: used.entries - 1, chars: used.chars - charCount(item.entry.text) }
      : used;
  };

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(keyword.trim()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  const load = useCallback(async () => {
    try {
      const filter: MemoryListFilter = {
        ...scopeFilter(scopeKey),
        keyword: query || null,
        tag: tag || null,
        offset: 0,
        limit,
      };
      setPage(await invokeCmd(CMD.MEMORY_LIST, { filter }));
    } catch (e) {
      onError(String(e));
    }
  }, [scopeKey, query, tag, limit, onError]);

  useEffect(() => {
    void load();
  }, [load]);
  useSettingsChanged(MEMORY_SECTIONS, load);

  const describe = (e: unknown) => describeMemoryError(e, t);

  const fail = (e: unknown) => {
    onError(describe(e));
    void load();
  };

  const save = async (item: MemoryAdminEntry, change: MemoryChangeInput) => {
    try {
      const next = await invokeCmd(CMD.MEMORY_UPDATE, {
        id: item.entry.id,
        workspaceUuid: item.entry.workspace_uuid,
        expectedRevision: item.revision,
        kind: change.kind ?? null,
        title: change.title ?? null,
        text: change.text,
        tags: change.tags,
        scopeToken: requireAccountScopeToken(),
      });
      // 深刻记忆的增减或改字数都会改变额度，需要重新拉取用量。
      if (next.entry.kind === "deep" || item.entry.kind === "deep") {
        await load();
      } else {
        setPage(
          (prev) =>
            prev && {
              ...prev,
              items: prev.items.map((it) => (it.entry.id === next.entry.id ? next : it)),
            },
        );
      }
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  };

  const remove = async (item: MemoryAdminEntry) => {
    try {
      await invokeCmd(CMD.MEMORY_DELETE, {
        id: item.entry.id,
        workspaceUuid: item.entry.workspace_uuid,
        expectedRevision: item.revision,
        scopeToken: requireAccountScopeToken(),
      });
      await load();
    } catch (e) {
      fail(e);
    }
  };

  const add = async (draft: MemoryDraft) => {
    const project = draft.target !== USER_KEY;
    try {
      await invokeCmd(CMD.MEMORY_CREATE, {
        scope: project ? "project" : "user",
        workspaceUuid: project ? draft.target : null,
        kind: draft.kind,
        title: draft.kind === "experience" && draft.title.trim() ? draft.title.trim() : null,
        text: draft.text,
        tags: draft.tags,
        scopeToken: requireAccountScopeToken(),
      });
      setAdding(false);
      await load();
      return true;
    } catch (e) {
      onError(describe(e));
      return false;
    }
  };

  const groups = useMemo(() => {
    const map = new Map<string, MemoryAdminEntry[]>();
    for (const item of page?.items ?? []) {
      const key = groupKey(item);
      map.set(key, [...(map.get(key) ?? []), item]);
    }
    return [...map.entries()].sort(([a], [b]) => (a === USER_KEY ? -1 : b === USER_KEY ? 1 : 0));
  }, [page]);

  const projectOptions: Array<SettingsOption<string>> = (workspaces ?? []).map((ws) => ({
    value: ws.uuid,
    label: ws.name,
  }));
  const userOption = { value: USER_KEY, label: t("memoryPrompts.memory.scopeUser") };
  const tagOptions: Array<SettingsOption<string>> = [
    { value: "", label: t("memoryPrompts.memory.allTags") },
    ...(page?.tags ?? []).map((name) => ({ value: name, label: `#${name}` })),
  ];
  const shown = page?.items.length ?? 0;

  const renderRows = (items: MemoryAdminEntry[]) =>
    items.map((item) => (
      <MemoryEntryRow
        key={item.entry.id}
        item={item}
        budget={budgetExcluding(item)}
        onSave={save}
        onDelete={remove}
      />
    ));
  const emptyColumn = (
    <div className="px-4 py-1.5 text-caption text-fg-subtle">
      {t("memoryPrompts.memory.columnEmpty")}
    </div>
  );

  return (
    // 页名已是「长期记忆」：不挂同名小节标题，说明一行，生效时机与作用范围收进了解更多（12-01）。
    <SettingsSection
      description={
        <SettingsDescMore
          text={t("memoryPrompts.memory.description")}
          title={t("memoryPrompts.memory.title")}
          detail={t("memoryPrompts.memory.descriptionDetail")}
        />
      }
    >
      <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
        <div className={DROPDOWN_CLASS}>
          <SettingsDropdown
            value={scopeKey}
            onChange={setScopeKey}
            ariaLabel={t("memoryPrompts.memory.scopeAll")}
            options={[
              { value: ALL_KEY, label: t("memoryPrompts.memory.scopeAll") },
              userOption,
              ...projectOptions,
            ]}
          />
        </div>
        <input
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          aria-label={t("memoryPrompts.memory.search")}
          placeholder={t("memoryPrompts.memory.search")}
          className={`${MEMORY_INPUT_CLASS} flex-1`}
        />
        <div className={DROPDOWN_CLASS}>
          <SettingsDropdown
            value={tag}
            onChange={setTag}
            ariaLabel={t("memoryPrompts.memory.allTags")}
            options={tagOptions}
          />
        </div>
        <span className="text-caption text-fg-subtle">
          {t("memoryPrompts.memory.count", { count: page?.total ?? 0 })}
        </span>
        <SettingsActionButton inline disabled={adding} onClick={() => setAdding(true)}>
          <Plus size={14} className="mr-1 inline" />
          {t("memoryPrompts.memory.add")}
        </SettingsActionButton>
      </div>
      {adding && (
        <MemoryAddForm
          defaultTarget={USER_KEY}
          targetOptions={[userOption, ...projectOptions]}
          budgetOf={budgetOf}
          onAdd={add}
          onCancel={() => setAdding(false)}
        />
      )}
      {page && shown === 0 ? (
        <div className="px-4 py-3 text-caption text-fg-subtle">
          {t("memoryPrompts.memory.empty")}
        </div>
      ) : (
        groups.map(([key, items]) => {
          const deep = items
            .filter((item) => item.entry.kind === "deep")
            .sort((a, b) => a.entry.created_at - b.entry.created_at);
          const experience = items.filter((item) => item.entry.kind === "experience");
          const used = budgetOf(key);
          return (
            <div key={key} data-testid="memory-group">
              <div className="bg-chat-inset px-4 py-1.5 text-caption font-medium text-fg-secondary">
                {groupLabel(key)}
              </div>
              <div data-testid="memory-column-deep">
                <div className="flex items-center gap-2 px-4 pt-2 text-micro text-fg-muted">
                  <span className="font-medium text-fg-secondary">
                    {t("memoryPrompts.memory.kindDeep")}
                  </span>
                  <span
                    data-testid="memory-deep-usage"
                    className={budgetFull(used) ? "text-warning" : ""}
                  >
                    {t("memoryPrompts.memory.deepUsage", {
                      entries: used.entries,
                      entriesMax: MEMORY_DEEP_MAX_ENTRIES_PER_SCOPE,
                      chars: used.chars.toLocaleString(),
                      charsMax: MEMORY_DEEP_MAX_TOTAL_CHARS_PER_SCOPE.toLocaleString(),
                    })}
                  </span>
                </div>
                {deep.length ? renderRows(deep) : emptyColumn}
              </div>
              <div data-testid="memory-column-experience">
                <div className="px-4 pt-2 text-micro font-medium text-fg-secondary">
                  {t("memoryPrompts.memory.kindExperience")}
                </div>
                {experience.length ? renderRows(experience) : emptyColumn}
              </div>
            </div>
          );
        })
      )}
      {page && shown < page.total && (
        <div className="px-4 py-2">
          <SettingsActionButton inline onClick={() => setLimit((n) => n + PAGE_SIZE)}>
            {t("memoryPrompts.memory.loadMore", { shown, total: page.total })}
          </SettingsActionButton>
        </div>
      )}
    </SettingsSection>
  );
}
