import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, Pin, PinOff, Plus } from "../../shared/ui/icons";
import { FullscreenOutlined } from "@ant-design/icons";
import { AssistantOrbVisual } from "../../components/Layout/AssistantOrbButton";
import { ChatThreadView } from "../chat/ChatThreadView";
import { CMD } from "../../platform/commands";
import { invokeCommand } from "../../platform/invoke";
import { collapseIsland, exitIsland } from "./islandController";
import { shouldCollapseOnEscape } from "./islandEscape";
import { useIslandStore } from "./islandStore";
import { newIslandThread } from "./islandThreadActions";
import { IslandThreadSwitcher } from "./IslandThreadSwitcher";

/**
 * 胶囊：小球展开后的完整对话界面（消息流 + 输入框 + 语音，与工作区同一套 `ChatThreadView`）。
 *
 * 头部：小球本体（缩到左侧，点它收回）、对话切换器（标题按钮，只占文字宽度）、固定、
 * 新对话、回到工作区、收起。头部空白处按住可拖动窗口。收起有两个来源：头部 / Esc 主动收起，
 * 以及点岛以外的地方失焦（见 `islandAutoCollapse.ts`）；固定后失焦不再收起。切换列表 / 菜单 /
 * 重命名开着时 Esc 只关它们（见 `islandEscape.ts`）。
 *
 * `collapsing`：正在收起，胶囊已经不再接受操作，只是盖在小球上播完退出动画（见
 * `IslandShell` 的 `useCollapsingCapsule`）。
 */
export function IslandCapsule({
  threadId,
  collapsing,
}: {
  threadId: string | null;
  collapsing?: boolean;
}) {
  const { t } = useTranslation("shell");
  const pinned = useIslandStore((s) => s.pinned);
  const setPinned = useIslandStore((s) => s.setPinned);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // 上面有层（切换列表 / 菜单 / 重命名）开着时 Esc 已被消费；输入框里的 Esc 交给输入框。
      if (shouldCollapseOnEscape(e)) void collapseIsland();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const startDrag = (e: React.MouseEvent) => {
    if (e.button !== 0 || e.detail > 1) return;
    if ((e.target as Element).closest("button")) return;
    e.preventDefault();
    void invokeCommand<void>(CMD.WINDOW_START_DRAGGING).catch(() => {});
  };

  return (
    <div className="sd-island-capsule sd-system-ui" data-phase={collapsing ? "out" : undefined}>
      <header className="sd-island-capsule__header" onMouseDown={startDrag}>
        <button
          type="button"
          className="sd-siri-orb sd-island-capsule__orb"
          title={t("island.capsule.collapse")}
          aria-label={t("island.capsule.collapse")}
          onClick={() => void collapseIsland()}
        >
          <AssistantOrbVisual />
        </button>
        <IslandThreadSwitcher threadId={threadId} />
        <div className="sd-island-capsule__actions">
          <button
            type="button"
            className="sd-island-capsule__action"
            data-active={pinned ? "true" : undefined}
            aria-pressed={pinned}
            title={t(pinned ? "island.capsule.unpin" : "island.capsule.pin")}
            aria-label={t(pinned ? "island.capsule.unpin" : "island.capsule.pin")}
            onClick={() => setPinned(!pinned)}
          >
            {pinned ? <PinOff size={15} /> : <Pin size={15} />}
          </button>
          <button
            type="button"
            className="sd-island-capsule__action"
            title={t("island.capsule.newThread")}
            aria-label={t("island.capsule.newThread")}
            onClick={newIslandThread}
          >
            <Plus size={15} />
          </button>
          <button
            type="button"
            className="sd-island-capsule__action"
            title={t("island.capsule.backToWorkspace")}
            aria-label={t("island.capsule.backToWorkspace")}
            onClick={() => void exitIsland()}
          >
            <FullscreenOutlined style={{ fontSize: 15 }} />
          </button>
          <button
            type="button"
            className="sd-island-capsule__action"
            title={t("island.capsule.collapse")}
            aria-label={t("island.capsule.collapse")}
            onClick={() => void collapseIsland()}
          >
            <ChevronDown size={15} />
          </button>
        </div>
      </header>
      <div className="sd-island-capsule__body">
        <ChatThreadView key={threadId ?? "draft"} threadId={threadId} active compact />
      </div>
    </div>
  );
}
