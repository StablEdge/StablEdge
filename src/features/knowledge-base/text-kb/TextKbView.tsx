/**
 * 文本知识库主界面（方案第三节）：左侧入口切换、搜索与目录树，右侧阅读 / 编辑文档。
 */
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  BookOpen,
  Library,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  X,
} from "../../../shared/ui/icons";
import {
  cloudErrorMessage,
  renameErrorMessage,
  reorderErrorMessage,
} from "../../../components/KnowledgeBase/cloudErrorMessage";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { TEAM_AUTH } from "../../../flavor/teamAuth";
import { extractOutline, findOutlineEntry } from "./documentOutline";
import { TEXT_KB_TREE_WIDTH_PX } from "./constants";
import { TextKbDialogs } from "./TextKbDialogs";
import { TextKbDocumentPane } from "./TextKbDocumentPane";
import { TextKbSearchResults } from "./TextKbSearchResults";
import { TextKbTree } from "./TextKbTree";
import { useTextKbActions, type TextKbErrorContext } from "./useTextKbActions";
import { useTextKbSearch, type TextKbBlockHit } from "./useTextKbSearch";
import { useTextKbTree } from "./useTextKbTree";

const ICON_SIZE = 14;
const EMPTY_ICON_SIZE = 28;
const ICON_BUTTON =
  "rounded p-1 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-40";
const ALL_KBS = "";

export function TextKbView() {
  const { t } = useTranslation("kb");
  const [error, setError] = useState<string | null>(null);
  const reportError = useCallback((cause: unknown) => setError(cloudErrorMessage(t, cause)), [t]);
  const tree = useTextKbTree(reportError);
  const search = useTextKbSearch(tree, reportError);
  const reportActionError = useCallback(
    (cause: unknown, context?: TextKbErrorContext) => {
      const message =
        context === "rename"
          ? renameErrorMessage(t, cause)
          : context === "reorder"
            ? reorderErrorMessage(t, cause)
            : cloudErrorMessage(t, cause);
      setError(message);
    },
    [t],
  );
  const actions = useTextKbActions(tree, reportActionError);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState(ALL_KBS);

  const openBlock = async (hit: TextKbBlockHit) => {
    try {
      const outline = extractOutline(await tree.loadMarkdown(hit.doc));
      tree.openDoc(
        hit.kb,
        hit.doc,
        findOutlineEntry(outline, hit.headingPath)?.headingIndex ?? null,
      );
    } catch (cause) {
      reportError(cause);
    }
  };

  const canCreateKb = Boolean(tree.entry?.capabilities.can_create_folder);
  const runSearch = () => search.search(query, scope || null);

  return (
    <div className="flex min-h-0 flex-1 bg-surface-muted" data-testid="text-kb-view">
      <aside
        className="flex shrink-0 flex-col border-r border-line bg-surface"
        style={{ width: TEXT_KB_TREE_WIDTH_PX }}
      >
        <div className="space-y-2 border-b border-line px-3 py-2">
          <div className="flex items-center gap-1">
            {tree.entries.length > 1 ? (
              <select
                aria-label={t("text.entry")}
                value={tree.entry?.uuid ?? ""}
                onChange={(event) =>
                  tree.setEntry(tree.entries.find((e) => e.uuid === event.target.value) ?? null)
                }
                className="h-7 min-w-0 flex-1 rounded border border-line bg-surface px-2 text-caption text-fg"
              >
                {tree.entries.map((entry) => (
                  <option key={entry.uuid} value={entry.uuid}>
                    {entry.name}
                  </option>
                ))}
              </select>
            ) : (
              <span className="min-w-0 flex-1 truncate text-caption font-semibold text-fg-secondary">
                {tree.entry?.name ?? t("text.title")}
              </span>
            )}
            <button
              type="button"
              className={ICON_BUTTON}
              title={t("text.action.newKb")}
              aria-label={t("text.action.newKb")}
              disabled={!canCreateKb}
              onClick={() => actions.setDialog({ kind: "createKb" })}
            >
              <Plus size={ICON_SIZE} />
            </button>
            <button
              type="button"
              className={ICON_BUTTON}
              title={t("text.action.refresh")}
              aria-label={t("text.action.refresh")}
              onClick={tree.refreshAll}
            >
              <RefreshCw size={ICON_SIZE} />
            </button>
          </div>
          <div className="flex items-center gap-1 rounded border border-line px-2">
            <Search size={ICON_SIZE} className="shrink-0 text-fg-subtle" />
            <input
              value={query}
              placeholder={t("text.search.placeholder")}
              aria-label={t("text.search.placeholder")}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => event.key === "Enter" && runSearch()}
              className="h-7 min-w-0 flex-1 bg-transparent text-caption text-fg outline-none"
            />
            {search.active ? (
              <button
                type="button"
                className={ICON_BUTTON}
                aria-label={t("text.search.clear")}
                title={t("text.search.clear")}
                onClick={() => {
                  setQuery("");
                  search.clear();
                }}
              >
                <X size={ICON_SIZE} />
              </button>
            ) : null}
          </div>
          {tree.kbs.length > 1 ? (
            <select
              aria-label={t("text.search.scope")}
              value={scope}
              onChange={(event) => setScope(event.target.value)}
              className="h-7 w-full rounded border border-line bg-surface px-2 text-caption text-fg-secondary"
            >
              <option value={ALL_KBS}>{t("text.search.allKbs")}</option>
              {tree.kbs.map((kb) => (
                <option key={kb.uuid} value={kb.uuid}>
                  {kb.name}
                </option>
              ))}
            </select>
          ) : null}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {search.active || search.loading ? (
            <TextKbSearchResults
              search={search}
              onOpenDoc={(hit) => tree.openDoc(hit.kb, hit.doc)}
              onOpenBlock={(hit) => void openBlock(hit)}
            />
          ) : tree.loading ? (
            <div className="flex justify-center py-6 text-fg-subtle">
              <Loader2
                size={ICON_SIZE}
                className="animate-spin"
                aria-label={t("text.tree.loading")}
              />
            </div>
          ) : tree.kbs.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
              <Library size={EMPTY_ICON_SIZE} className="text-fg-subtle" />
              <p className="text-caption text-fg-muted">
                {tree.entry ? t("text.empty.noKb") : t("text.empty.noEntry")}
              </p>
              {canCreateKb ? (
                <button
                  type="button"
                  className="rounded-md bg-brand px-3 py-1 text-caption text-on-accent hover:bg-brand-hover"
                  onClick={() => actions.setDialog({ kind: "createKb" })}
                >
                  {t("text.action.newKb")}
                </button>
              ) : null}
            </div>
          ) : (
            <TextKbTree tree={tree} actions={actions} />
          )}
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        {error ? (
          <InlineAlert
            tone="danger"
            role="alert"
            className="m-3"
            icon={<AlertTriangle size={ICON_SIZE} />}
            actions={
              <>
                <TEAM_AUTH.RealNameWebAction message={error} />
                <button
                  type="button"
                  className={ICON_BUTTON}
                  aria-label={t("text.dismiss")}
                  title={t("text.dismiss")}
                  onClick={() => setError(null)}
                >
                  <X size={ICON_SIZE} />
                </button>
              </>
            }
          >
            {error}
          </InlineAlert>
        ) : null}
        {tree.selection ? (
          <TextKbDocumentPane tree={tree} selection={tree.selection} onError={reportError} />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-fg-subtle">
            <BookOpen size={EMPTY_ICON_SIZE} />
            <p className="text-caption">{t("text.empty.noSelection")}</p>
          </div>
        )}
      </div>
      <TextKbDialogs actions={actions} kbs={tree.kbs} />
    </div>
  );
}
