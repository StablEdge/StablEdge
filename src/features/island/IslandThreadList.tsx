import { useTranslation } from "react-i18next";
import { Plus } from "../../shared/ui/icons";
import type { Thread } from "../../entities/chat/types";
import { buildIslandThreadSections } from "./islandRoster";
import { newIslandThread, switchIslandThread } from "./islandThreadActions";
import {
  ISLAND_SWITCHER_DIVIDER_CLASS,
  ISLAND_SWITCHER_EMPTY_CLASS,
  ISLAND_SWITCHER_GROUP_LABEL_CLASS,
  ISLAND_SWITCHER_ICON_SIZE,
  ISLAND_SWITCHER_ITEM_CLASS,
  ISLAND_SWITCHER_ROW_CLASS,
  ISLAND_SWITCHER_ROW_IDLE_CLASS,
} from "./islandSwitcherConstants";
import { IslandThreadRow } from "./IslandThreadRow";
import { useIslandThreads } from "./useIslandThreads";

/** 切换列表正文：顶部「+ 新对话」，下面置顶一组、其余按时间分组。只列岛里建过的对话。 */
export function IslandThreadList({
  currentId,
  onClose,
  onRequestDelete,
}: {
  currentId: string | null;
  onClose: () => void;
  onRequestDelete: (thread: Thread, displayTitle: string) => void;
}) {
  const { t } = useTranslation("shell");
  const { t: tChat } = useTranslation("chat");
  const threads = useIslandThreads();
  const sections = buildIslandThreadSections(threads, Date.now(), t("island.switcher.pinned"));

  return (
    <>
      <div className={`${ISLAND_SWITCHER_ROW_CLASS} ${ISLAND_SWITCHER_ROW_IDLE_CLASS}`}>
        <button
          type="button"
          role="menuitem"
          className={ISLAND_SWITCHER_ITEM_CLASS}
          onClick={() => {
            newIslandThread();
            onClose();
          }}
        >
          <Plus size={ISLAND_SWITCHER_ICON_SIZE} className="shrink-0 text-fg-muted" />
          <span className="min-w-0 flex-1 truncate">{t("island.capsule.newThread")}</span>
        </button>
      </div>
      <div className={ISLAND_SWITCHER_DIVIDER_CLASS} />
      {sections.length === 0 ? (
        <p className={ISLAND_SWITCHER_EMPTY_CLASS}>{tChat("history.empty")}</p>
      ) : (
        sections.map((section) => (
          <div key={section.id} role="group" aria-label={section.label}>
            <p className={ISLAND_SWITCHER_GROUP_LABEL_CLASS}>{section.label}</p>
            {section.threads.map((thread) => (
              <IslandThreadRow
                key={thread.id}
                thread={thread}
                active={thread.id === currentId}
                onSelect={(id) => {
                  if (id !== currentId) switchIslandThread(id);
                  onClose();
                }}
                onRequestDelete={onRequestDelete}
              />
            ))}
          </div>
        ))
      )}
    </>
  );
}
