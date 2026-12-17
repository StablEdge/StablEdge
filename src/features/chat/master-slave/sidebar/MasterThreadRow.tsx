/**
 * 左栏主对话行：行首图标位是「网络」图标，行尾是收起时的状态点、待确定数与「从对话数 + chevron」，
 * 两处都能展开 / 收起从对话（状态持久在 sidebarMasterExpandStore，标签组 ∨ 菜单「全部在左栏展开」也写它）；
 * 展开后从对话缩进一层，图标位里画各自的状态点。
 * 对话行本身复用 SidebarThreadItem（重命名 / 置顶 / 删除 / 拖拽引用都照旧）。
 */
import { useMemo, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight } from "../../../../shared/ui/icons";
import type { Thread } from "../../../../entities/chat/types";
import { Collapse } from "../../../../shared/ui/Collapse";
import { ToneTag } from "../../../../shared/ui/ToneTag";
import { useChatStore } from "../../../../stores/chatStore";
import { SidebarThreadItem } from "../../../../components/Layout/SidebarThreadItem";
import type { SidebarThreadRowProps } from "../../../../components/Layout/workspaceSidebar/sidebarRowTypes";
import type { ThreadLinkGroup } from "../threadLinkApi";
import { LinkStatusDot, LinkStatusDots } from "../LinkStatusDots";
import { summarizeDots, useSlaveTones } from "../linkStatus";
import {
  LINK_DOT_TONE,
  SIDEBAR_LINK_PROJECT_TAG_CLASS,
  SIDEBAR_LINK_TOGGLE_CLASS,
  SIDEBAR_LINK_TOGGLE_CLOSED_CLASS,
  SIDEBAR_LINK_TOGGLE_OPEN_CLASS,
  SIDEBAR_SLAVE_CHEVRON_CLASS,
  SIDEBAR_SLAVE_CHEVRON_OPEN_CLASS,
  SIDEBAR_SLAVE_CHEVRON_SIZE,
  SIDEBAR_SLAVE_COUNT_CLASS,
  SIDEBAR_SLAVE_COUNT_TOGGLE_CLASS,
  SIDEBAR_SLAVE_INDENT_CLASS,
} from "../constants";
import { NetworkIcon } from "../NetworkIcon";
import { SIDEBAR_ROW_ICON_SIZE } from "../../../../components/Layout/workspaceSidebar/rowGeometry";
import {
  SIDEBAR_ICON_CENTER_LEFT_CLASS,
  SIDEBAR_NESTED_RAIL_CLASS,
  useSidebarRowDepth,
} from "../../../../components/Layout/workspaceSidebar/sidebarRowDepth";
import { isMasterExpanded, useSidebarMasterExpandStore } from "./sidebarMasterExpandStore";
import { linkedSlaves } from "./groupThreadsByLink";
import { useSidebarLinkContext } from "./sidebarLinkContext";
import { QuestionPendingButton } from "../question/QuestionPendingBadge";
import { useSidebarMasterSlaveEntries } from "../sidebarMasterSlaveEntries";
import { useThreadRenameStore } from "../../../../components/Layout/workspaceSidebar/useThreadRename";

export interface MasterThreadRowProps {
  master: Thread;
  group: ThreadLinkGroup;
  rowProps: SidebarThreadRowProps;
  /** 跨项目组：每行带所属项目小标签。 */
  showProject?: boolean;
  /**
   * 与普通对话行一致的拖拽落点 / 移动到分组，主、从对话行都用。
   * 跨项目组里主、从对话分属不同项目，传函数按每条对话取。
   */
  itemProps?: MasterRowItemProps | ((thread: Thread) => MasterRowItemProps | undefined);
}

export type MasterRowItemProps = Pick<
  ComponentProps<typeof SidebarThreadItem>,
  "moveTargets" | "currentFolderId" | "onMoveToFolder" | "resolveDropTarget"
>;

function ProjectTag({ workspaceUuid }: { workspaceUuid: string | null | undefined }) {
  const { t } = useTranslation("chat");
  const link = useSidebarLinkContext();
  const name = link?.projectName(workspaceUuid) ?? t("masterSlave.sidebar.noProject");
  return (
    <span data-testid="sidebar-link-project" className="inline-flex min-w-0 shrink-0">
      <ToneTag tone="neutral" title={name} className={SIDEBAR_LINK_PROJECT_TAG_CLASS}>
        <span className="truncate">{name}</span>
      </ToneTag>
    </span>
  );
}

export function MasterThreadRow({
  master,
  group,
  rowProps,
  showProject = false,
  itemProps,
}: MasterThreadRowProps) {
  const { t } = useTranslation("chat");
  const depth = useSidebarRowDepth();
  const tones = useSlaveTones([group]);
  const toneList = group.slaves.map((slave) => tones[slave.thread_id] ?? LINK_DOT_TONE.IDLE);
  const hasError = summarizeDots(toneList).hasError;
  const record = useSidebarMasterExpandStore((s) => s.records[master.id]);
  const setExpanded = useSidebarMasterExpandStore((s) => s.set);
  const expanded = isMasterExpanded(record, "master", hasError);
  // 从对话已从所在列表剔除，这里按全量对话取回。
  const threads = useChatStore((s) => s.threads);
  const slaves = useMemo(
    () => linkedSlaves(group, new Map(threads.map((thread) => [thread.id, thread]))),
    [group, threads],
  );
  const menuEntries = useSidebarMasterSlaveEntries();
  const label = expanded ? t("masterSlave.sidebar.collapse") : t("masterSlave.sidebar.expand");
  const countLabel = t("masterSlave.capsule.slaveCount", { count: group.slaves.length });
  const toggle = () => setExpanded(master.id, "master", !expanded);
  // 改名时网络钮叠在输入框左端：点进去定位光标会点中它，输入框失焦提交、编辑态闪退（0036）。
  const renaming = useThreadRenameStore((s) => s.editingId === master.id);
  const itemPropsFor = (thread: Thread) =>
    typeof itemProps === "function" ? itemProps(thread) : itemProps;

  return (
    <div data-testid="sidebar-master-row" data-master-id={master.id}>
      {/* 行尾内容都放进对话行自己的 actionSlot：高亮框与普通行同宽、同圆角，
          计数不进标题的截断容器，也不再把行挤出列表宽度。
          网络图标叠在对话行的图标位上：不占行外空间，分组内外都与普通对话的标题同列。 */}
      <div className="relative min-w-0">
        <SidebarThreadItem
          thread={master}
          isActive={rowProps.activeThreadId === master.id}
          trailingSlot={expanded ? undefined : <LinkStatusDots tones={toneList} />}
          actionSlot={
            <>
              {showProject && <ProjectTag workspaceUuid={master.workspaceUuid} />}
              <QuestionPendingButton masterId={master.id} />
              <button
                type="button"
                aria-expanded={expanded}
                aria-label={`${label} · ${countLabel}`}
                title={`${label} · ${countLabel}`}
                data-testid="sidebar-master-count-toggle"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={toggle}
                className={SIDEBAR_SLAVE_COUNT_TOGGLE_CLASS}
              >
                <span className={SIDEBAR_SLAVE_COUNT_CLASS} data-testid="sidebar-slave-count">
                  {group.slaves.length}
                </span>
                <ChevronRight
                  size={SIDEBAR_SLAVE_CHEVRON_SIZE}
                  aria-hidden="true"
                  data-testid="sidebar-master-chevron"
                  className={`${SIDEBAR_SLAVE_CHEVRON_CLASS} ${
                    expanded ? SIDEBAR_SLAVE_CHEVRON_OPEN_CLASS : ""
                  }`}
                />
              </button>
            </>
          }
          {...itemPropsFor(master)}
          onSwitch={rowProps.onSwitch}
          onDelete={rowProps.onDelete}
          onRename={rowProps.onRename}
          onTogglePin={rowProps.onTogglePin}
          iconSlot={null}
          extraMenuEntries={menuEntries}
        />
        {!renaming && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={label}
            title={label}
            data-testid="sidebar-master-toggle"
            // 点展开钮不能顺带触发外层的按下处理（拖拽、排序）。
            onPointerDown={(event) => event.stopPropagation()}
            onClick={toggle}
            className={`${SIDEBAR_LINK_TOGGLE_CLASS} ${SIDEBAR_ICON_CENTER_LEFT_CLASS[depth]} ${
              expanded ? SIDEBAR_LINK_TOGGLE_OPEN_CLASS : SIDEBAR_LINK_TOGGLE_CLOSED_CLASS
            }`}
          >
            <NetworkIcon size={SIDEBAR_ROW_ICON_SIZE} />
          </button>
        )}
      </div>
      <Collapse open={expanded}>
        <div
          className={`space-y-0.5 ${SIDEBAR_NESTED_RAIL_CLASS[depth]} ${SIDEBAR_SLAVE_INDENT_CLASS}`}
        >
          {slaves.map((slave) => (
            <div key={slave.id} className="min-w-0" data-testid="sidebar-slave-row">
              <SidebarThreadItem
                thread={slave}
                isActive={rowProps.activeThreadId === slave.id}
                nested
                {...itemPropsFor(slave)}
                onSwitch={rowProps.onSwitch}
                onDelete={rowProps.onDelete}
                onRename={rowProps.onRename}
                onTogglePin={rowProps.onTogglePin}
                iconSlot={<LinkStatusDot tone={tones[slave.id] ?? LINK_DOT_TONE.IDLE} />}
                extraMenuEntries={menuEntries}
                // 从对话没有自己的待确定：它的问题记在主对话组里，由主对话行的角标统计。
                actionSlot={
                  showProject ? <ProjectTag workspaceUuid={slave.workspaceUuid} /> : undefined
                }
              />
            </div>
          ))}
        </div>
      </Collapse>
    </div>
  );
}
