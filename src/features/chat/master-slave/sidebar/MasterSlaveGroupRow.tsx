/**
 * 左栏跨项目「主从组」行：与项目抽屉并列，展开后第一行是主对话，
 * 主对话再展开看到从对话；每行带所属项目小标签。
 * 组标题行是「设为协作对话」落点：别的项目的对话拖上来即设为该主对话的协作对话。
 */
import { useTranslation } from "react-i18next";
import { ArrowLeftRight, ChevronRight } from "../../../../shared/ui/icons";
import { Collapse } from "../../../../shared/ui/Collapse";
import type { SidebarThreadRowProps } from "../../../../components/Layout/workspaceSidebar/sidebarRowTypes";
import { resolveThreadDisplayTitle } from "../../../../stores/chatActions/threadTitle";
import { LinkStatusDots } from "../LinkStatusDots";
import { summarizeDots, useSlaveTones } from "../linkStatus";
import { LINK_DOT_TONE, SIDEBAR_LINK_GROUP_ROW_CLASS } from "../constants";
import type { CrossLinkGroup } from "./groupThreadsByLink";
import { MasterThreadRow } from "./MasterThreadRow";
import { isMasterExpanded, useSidebarMasterExpandStore } from "./sidebarMasterExpandStore";
import { useCrossGroupItemProps } from "./useCrossGroupItemProps";
import { linkDropZoneProps } from "../../sidebarFolders/sidebarDropTarget";

export interface MasterSlaveGroupRowProps {
  link: CrossLinkGroup;
  rowProps: SidebarThreadRowProps;
}

export function MasterSlaveGroupRow({ link, rowProps }: MasterSlaveGroupRowProps) {
  const { t } = useTranslation("chat");
  const { group, master } = link;
  const tones = useSlaveTones([group]);
  const toneList = group.slaves.map((slave) => tones[slave.thread_id] ?? LINK_DOT_TONE.IDLE);
  const hasError = summarizeDots(toneList).hasError;
  const record = useSidebarMasterExpandStore((s) => s.records[master.id]);
  const setExpanded = useSidebarMasterExpandStore((s) => s.set);
  const expanded = isMasterExpanded(record, "group", hasError);
  const title = resolveThreadDisplayTitle(master.title) || t("masterSlave.untitled");
  const name = t("masterSlave.sidebar.groupName", { master: title });
  const toggle = () => setExpanded(master.id, "group", !expanded);
  const itemProps = useCrossGroupItemProps();

  return (
    <div className="rounded-lg border border-transparent" data-testid="sidebar-link-group">
      <div
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        title={name}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            toggle();
          }
        }}
        className={SIDEBAR_LINK_GROUP_ROW_CLASS}
        {...linkDropZoneProps(master.id)}
      >
        <ArrowLeftRight size={14} className="shrink-0 text-brand" aria-hidden="true" />
        <span className="truncate">{name}</span>
        <span className="flex shrink-0 items-center gap-0.5 text-micro opacity-50">
          ({link.slaves.length + 1})
          <ChevronRight
            size={11}
            aria-hidden="true"
            className={`shrink-0 transition-transform reduce-motion:transition-none ${expanded ? "rotate-90" : ""}`}
          />
        </span>
        {!expanded && <LinkStatusDots tones={toneList} className="ml-auto" />}
      </div>
      <Collapse open={expanded}>
        <div className="mt-0.5">
          <MasterThreadRow
            master={master}
            group={group}
            rowProps={rowProps}
            itemProps={itemProps}
            showProject
          />
        </div>
      </Collapse>
    </div>
  );
}
