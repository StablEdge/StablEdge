/** 搜索结果：文档命中与段落命中两组；点击段落命中会打开文档并跳到所在章节。 */
import { FileText, Loader2, Pilcrow } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { TEXT_KB_PATH_SEPARATOR } from "./constants";
import { parseHighlight } from "./searchHighlight";
import type { TextKbBlockHit, TextKbDocHit, TextKbSearchModel } from "./useTextKbSearch";

const ICON_SIZE = 14;
const HIT_CLASS =
  "block w-full rounded px-2 py-1.5 text-left transition-colors hover:bg-surface-hover";

function Highlight({ html }: { html: string }) {
  return (
    <span className="line-clamp-2 text-caption text-fg-muted">
      {parseHighlight(html).map((part, i) =>
        part.marked ? (
          <mark key={i} className="rounded bg-surface-active px-0.5 text-fg">
            {part.text}
          </mark>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </span>
  );
}

interface Props {
  search: TextKbSearchModel;
  onOpenDoc: (hit: TextKbDocHit) => void;
  onOpenBlock: (hit: TextKbBlockHit) => void;
}

export function TextKbSearchResults({ search, onOpenDoc, onOpenBlock }: Props) {
  const { t } = useTranslation("kb");
  const empty = search.docHits.length === 0 && search.blockHits.length === 0;
  return (
    <div className="space-y-3 px-1 py-2" aria-live="polite">
      {search.docHits.length > 0 ? (
        <section>
          <h3 className="px-2 pb-1 text-micro font-semibold uppercase text-fg-subtle">
            {t("text.search.documents")}
          </h3>
          {search.docHits.map((hit) => (
            <button
              key={hit.doc.uuid}
              type="button"
              className={HIT_CLASS}
              onClick={() => onOpenDoc(hit)}
            >
              <span className="flex items-center gap-1.5 text-body text-fg">
                <FileText size={ICON_SIZE} className="shrink-0 text-info" />
                <span className="truncate">{hit.doc.name}</span>
                <span className="shrink-0 truncate text-caption text-fg-subtle">{hit.kb.name}</span>
              </span>
              <Highlight html={hit.highlight} />
            </button>
          ))}
        </section>
      ) : null}
      {search.blockHits.length > 0 ? (
        <section>
          <h3 className="px-2 pb-1 text-micro font-semibold uppercase text-fg-subtle">
            {t("text.search.sections")}
          </h3>
          {search.blockHits.map((hit) => (
            <button
              key={hit.nodeUuid}
              type="button"
              className={HIT_CLASS}
              onClick={() => onOpenBlock(hit)}
            >
              <span className="flex items-center gap-1.5 text-caption text-fg-secondary">
                <Pilcrow size={ICON_SIZE} className="shrink-0 text-fg-subtle" />
                <span className="truncate">
                  {[hit.doc.name, ...hit.headingPath].join(TEXT_KB_PATH_SEPARATOR)}
                </span>
              </span>
              <Highlight html={hit.highlight} />
            </button>
          ))}
        </section>
      ) : null}
      {empty && !search.loading ? (
        <p className="px-2 py-6 text-center text-caption text-fg-subtle">
          {search.hasMore ? t("text.search.emptyPage") : t("text.search.empty")}
        </p>
      ) : null}
      {search.loading ? (
        <div className="flex justify-center py-2 text-fg-subtle">
          <Loader2
            size={ICON_SIZE}
            className="animate-spin"
            aria-label={t("text.search.loading")}
          />
        </div>
      ) : search.hasMore ? (
        <button
          type="button"
          className="w-full rounded py-1.5 text-caption text-fg-muted hover:bg-surface-hover hover:text-fg"
          onClick={search.loadMore}
        >
          {t("text.search.loadMore")}
        </button>
      ) : null}
    </div>
  );
}
