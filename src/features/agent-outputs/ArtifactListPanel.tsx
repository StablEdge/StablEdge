import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Inbox } from "../../shared/ui/icons";
import { useArtifactOutputStore, type ArtifactPanelFilter } from "../../stores/artifactOutputStore";
import { useOverlayBrowserAvoidance } from "../../shared/ui/overlay/browserAvoidance";
import { useChatStore } from "../../stores/chatStore";
import { ArtifactPanelSettings } from "./ArtifactPanelSettings";
import { ArtifactPanelWindowButtons } from "./ArtifactPanelWindowButtons";
import { ArtifactRow } from "./ArtifactRow";
import { ArtifactSegmentTabs } from "./ArtifactSegmentTabs";
import {
  ARTIFACT_GROUP_HEADING_CLASS,
  ARTIFACT_PANEL_BODY_CLASS,
  ARTIFACT_PANEL_HEADER_CLASS,
  ARTIFACT_PANEL_INLINE_ERROR_CLASS,
  ARTIFACT_PANEL_LOAD_MORE_CLASS,
  ARTIFACT_PANEL_NOTICE_CLASS,
  ARTIFACT_PANEL_SKELETON_CLASS,
  ARTIFACT_PANEL_SKELETON_COUNT,
  ARTIFACT_PANEL_STATUS_CLASS,
  ARTIFACT_STATUS_ICON_SIZE,
} from "./drawerConstants";
import { useArtifactListSource } from "./useArtifactListSource";

const FILTERS: ArtifactPanelFilter[] = ["all", "thread"];

export interface ArtifactListPanelProps {
  /** 当前对话：用于「本对话」筛选、行的浅底与「本对话」来源。 */
  threadId: string | null;
  /** 对话区够宽，放得下常驻窗口；不够宽时图钉置灰。 */
  canDock: boolean;
  /** 常驻时不盖住任何内容，不必挂起原生浏览器视图。 */
  docked: boolean;
  /** 主对话里由外层分段栏画图钉 / 关闭，列表自己不再画。 */
  hideWindowButtons?: boolean;
}

function PanelStatus({ text }: { text: string }) {
  return (
    <div className={ARTIFACT_PANEL_STATUS_CLASS}>
      <Inbox size={ARTIFACT_STATUS_ICON_SIZE} className="text-fg-subtle" />
      <p>{text}</p>
    </div>
  );
}

export function ArtifactListPanel({
  threadId,
  canDock,
  docked,
  hideWindowButtons = false,
}: ArtifactListPanelProps) {
  const { t } = useTranslation("artifacts");
  const unseenIds = useArtifactOutputStore((state) => state.unseenIds);
  const filter = useArtifactOutputStore((state) => state.panelFilter);
  const setFilter = useArtifactOutputStore((state) => state.setPanelFilter);
  const pinned = useArtifactOutputStore((state) => state.pinned);
  const { visible, groups, nextCursor, loading, error, loadMore } = useArtifactListSource(
    filter,
    threadId,
  );
  const threads = useChatStore((state) => state.threads);
  useOverlayBrowserAvoidance(!docked);

  const threadTitles = useMemo(
    () => new Map(threads.map((thread) => [thread.id, thread.title])),
    [threads],
  );
  const unseen = useMemo(() => new Set(unseenIds), [unseenIds]);

  const filterTabs = useMemo(() => FILTERS.map((key) => ({ key, label: t(`filter.${key}`) })), [t]);
  const emptyText = filter === "thread" ? t("panel.emptyThread") : t("panel.empty");

  return (
    <section data-window-control="true" className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* 不写标题：窗口本身就是「最终产物」，标题栏只留范围切换和三个图标。 */}
      <header className={ARTIFACT_PANEL_HEADER_CLASS}>
        <ArtifactSegmentTabs
          value={filter}
          tabs={filterTabs}
          onChange={setFilter}
          ariaLabel={t("filter.label")}
        />
        <span className="flex-1" />
        <ArtifactPanelSettings />
        {hideWindowButtons ? null : <ArtifactPanelWindowButtons canDock={canDock} />}
      </header>
      {pinned && !canDock && !hideWindowButtons ? (
        <p className={ARTIFACT_PANEL_NOTICE_CLASS} role="status">
          {t("panel.dockSuspended")}
        </p>
      ) : null}
      {loading && visible.length === 0 ? (
        <div className="space-y-1 px-3" aria-hidden="true">
          {Array.from({ length: ARTIFACT_PANEL_SKELETON_COUNT }, (_, index) => (
            <div key={index} className={ARTIFACT_PANEL_SKELETON_CLASS} />
          ))}
        </div>
      ) : error && visible.length === 0 ? (
        <PanelStatus text={t("panel.error")} />
      ) : visible.length === 0 && !nextCursor ? (
        <PanelStatus text={emptyText} />
      ) : (
        <div className={ARTIFACT_PANEL_BODY_CLASS}>
          {groups.map((group) => (
            <section key={group.key} aria-labelledby={`artifact-group-${group.key}`}>
              <h3 id={`artifact-group-${group.key}`} className={ARTIFACT_GROUP_HEADING_CLASS}>
                {t(`group.${group.key}`)}
                <span className="ml-auto font-normal">{group.count}</span>
              </h3>
              <div className="sd-artifact-row-list">
                {group.items.map((row, index) => (
                  <ArtifactRow
                    key={row.id}
                    order={index}
                    row={row}
                    here={!!threadId && row.thread_id === threadId}
                    unseen={unseen.has(row.id)}
                    threadTitle={threadTitles.get(row.thread_id) ?? row.thread_id}
                  />
                ))}
              </div>
            </section>
          ))}
          {nextCursor ? (
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadMore()}
              className={ARTIFACT_PANEL_LOAD_MORE_CLASS}
            >
              {loading ? t("panel.loading") : t("panel.loadMore")}
            </button>
          ) : null}
          {error ? <p className={ARTIFACT_PANEL_INLINE_ERROR_CLASS}>{t("panel.error")}</p> : null}
        </div>
      )}
    </section>
  );
}
