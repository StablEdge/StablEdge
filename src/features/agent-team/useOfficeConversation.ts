import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { TeamConversationInfo, TeamTask } from "../../generated/commands";
import { formatDate, getLocale } from "../../i18n";
import { logger } from "../../platform/log";
import { buildRenderTurns } from "../../stores/renderTurns";
import { useChatStore } from "../../stores/chatStore";
import { useThreadHistoryHold } from "../chat/keep-alive";
import { MEMBER_STATE, USER_SPEAKER } from "./constants";
import { relayedTexts } from "./officeEvents";
import { officeMembers, officeMessages, type OfficeDivider } from "./officeFeed";
import { useProjectName } from "./officeProjects";
import { undelivered, useOfficeRelayStore } from "./officeRelay";
import { useOfficeStore } from "./officeStore";
import { useOfficeOutputs } from "./officeOutputs";
import { useOfficeTasks, type OfficeRound } from "./officeTasks";
import { loadWorkspaceChanges } from "./officeWorkspace";
import { teamErrorKeyOf } from "./teamErrors";
import type { MentionTarget } from "./mentions";
import type { Team, TeamConversation, TeamMessage, TeamRole } from "./types";

const TIME_OPTIONS: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
const DAY_OPTIONS: Intl.DateTimeFormatOptions = { month: "numeric", day: "numeric" };

export function formatOfficeTime(ms: number): string {
  const date = new Date(ms);
  const sameDay = date.toDateString() === new Date().toDateString();
  return formatDate(date, getLocale(), sameDay ? TIME_OPTIONS : DAY_OPTIONS);
}

/** 列表里没打开的办公室：只有标题、时间和成员，消息等打开时再读。 */
export function officeListEntry(office: TeamConversationInfo, team: Team | undefined) {
  return {
    id: office.threadId,
    teamId: office.teamId,
    title: office.title,
    updatedAt: formatOfficeTime(office.updatedAt),
    members: (team?.memberRoleIds ?? []).map((roleId) => ({
      roleId,
      state: MEMBER_STATE.IDLE,
      queue: [],
    })),
    messages: [],
  } satisfies TeamConversation;
}

export interface LiveOffice {
  conversation: TeamConversation;
  tasks: TeamTask[];
  rounds: OfficeRound[];
  streaming: boolean;
  /** 这一轮没跑完的原因；没有失败时为 `null`。 */
  error: string | null;
}

/** 打开的那间办公室：读出对话全文，跟着流式事件更新群聊与成员状态。 */
export function useOfficeConversation(
  office: TeamConversationInfo | null,
  team: Team | undefined,
  roleById: Map<string, TeamRole>,
): LiveOffice | null {
  const { t } = useTranslation("pages");
  const threadId = office?.threadId;
  const segments = useChatStore((state) =>
    threadId ? state.segmentsByThread[threadId] : undefined,
  );
  const streamingTurnId = useChatStore((state) =>
    threadId ? state.streamingByThread[threadId]?.turnId : undefined,
  );
  const notice = useChatStore((state) =>
    threadId ? state.errorNoticeByThread[threadId] : undefined,
  );
  const ensureThreadHydrated = useChatStore((state) => state.ensureThreadHydrated);
  const changes = useOfficeStore((state) =>
    threadId ? state.changesByThread[threadId] : undefined,
  );
  const projectName = useProjectName();
  useThreadHistoryHold(threadId);

  useEffect(() => {
    if (!threadId) return;
    ensureThreadHydrated(threadId).catch((error: unknown) =>
      logger.warn("office thread load failed:", error),
    );
    void loadWorkspaceChanges(threadId);
  }, [threadId, ensureThreadHydrated]);

  const turns = useMemo(() => buildRenderTurns(segments ?? []), [segments]);
  const dividers = useMemo<OfficeDivider[]>(
    () =>
      (changes ?? []).map((change, index) => ({
        id: `workspace-change-${index}`,
        at: change.changedAt,
        text: t("agentTeam.project.changed", {
          from: projectName(change.fromUuid),
          to: projectName(change.toUuid),
        }),
      })),
    [changes, projectName, t],
  );
  const members = useMemo<MentionTarget[]>(
    () =>
      (team?.memberRoleIds ?? []).flatMap((roleId) => {
        const role = roleById.get(roleId);
        return role ? [{ id: role.id, name: role.name }] : [];
      }),
    [team, roleById],
  );

  const pending = useOfficeRelayStore((state) =>
    threadId ? state.pendingByThread[threadId] : undefined,
  );
  const tasks = useOfficeTasks(threadId, Boolean(streamingTurnId));
  const outputs = useOfficeOutputs(threadId, Boolean(streamingTurnId));

  return useMemo(() => {
    if (!office || !team) return null;
    const runMembers = officeMembers(team, turns, streamingTurnId);
    const busy = runMembers.some((member) => member.state === MEMBER_STATE.WORKING);
    const errorKey = notice ? teamErrorKeyOf(notice.detail.code) : undefined;
    const waiting = undelivered(pending ?? [], relayedTexts(turns)).map(
      (item): TeamMessage => ({
        id: item.id,
        speaker: USER_SPEAKER,
        text: item.text,
        time: formatOfficeTime(item.at),
        relay: item.relayed ? "relayed" : "queued",
      }),
    );
    return {
      conversation: {
        ...officeListEntry(office, team),
        leadActivity: streamingTurnId
          ? t(busy ? "agentTeam.office.leadWaiting" : "agentTeam.office.leadWorking")
          : undefined,
        members: runMembers,
        messages: [
          ...officeMessages(
            turns,
            members,
            formatOfficeTime,
            streamingTurnId,
            dividers,
            outputs,
            tasks,
          ),
          ...waiting,
        ],
      },
      tasks,
      rounds: turns.flatMap((turn) =>
        turn.role === "user"
          ? [{ id: turn.turnId, at: turn.createdAt, title: turn.userText ?? "" }]
          : [],
      ),
      streaming: Boolean(streamingTurnId),
      error: notice ? (errorKey ? t(errorKey) : notice.detail.message) : null,
    };
  }, [office, team, turns, streamingTurnId, notice, members, dividers, pending, tasks, outputs, t]);
}
