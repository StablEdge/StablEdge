import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Building2 } from "../../shared/ui/icons";
import {
  LEAD_SPEAKER,
  MEMBER_STATE,
  MENTION_PREFIX,
  TEAM_ICON_SIZE,
  USER_SPEAKER,
} from "./constants";
import { useChatStore } from "../../stores/chatStore";
import { MemberDialog } from "./MemberDialog";
import { mentionTargets } from "./mentions";
import { NewOfficeMenu } from "./NewOfficeMenu";
import { OfficeDeleteDialog } from "./OfficeDeleteDialog";
import { OfficeFloor } from "./OfficeFloor";
import { OfficeList } from "./OfficeList";
import { OfficeProjectChip } from "./OfficeProject";
import { relayToLead } from "./officeRelay";
import { createOffice, sendOfficeMessage, useOfficeStore } from "./officeStore";
import { TeamChat } from "./TeamChat";
import { useTeamDirectory } from "./teamDirectory";
import { useTeamErrorText } from "./teamErrors";
import { officeListEntry, useOfficeConversation } from "./useOfficeConversation";
import type { Team, TeamRole } from "./types";

/**
 * 「办公室」子页：左边是各个办公室（一次团队对话一间），中间看大家在干什么，右边是群聊。
 * 一间都没有时只给新建入口。
 */
export function OfficeView({
  selectedId,
  onSelect,
}: {
  selectedId: string | null;
  onSelect: (conversationId: string) => void;
}) {
  const { t } = useTranslation("pages");
  const errorText = useTeamErrorText();
  const { roles, teams, roleById } = useTeamDirectory();
  const offices = useOfficeStore((state) => state.offices);
  const [createError, setCreateError] = useState<string | null>(null);
  const [openMemberId, setOpenMemberId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const busyKey = useChatStore((state) =>
    offices
      .filter((item) => state.streamingByThread[item.threadId])
      .map((item) => item.threadId)
      .join("\n"),
  );
  const busyIds = useMemo(() => new Set(busyKey ? busyKey.split("\n") : []), [busyKey]);

  const office = offices.find((item) => item.threadId === selectedId) ?? offices[0] ?? null;
  const liveOffice = useOfficeConversation(
    office,
    teams.find((item) => item.id === office?.teamId),
    roleById,
  );
  const conversations = offices.map((item) =>
    item.threadId === office?.threadId && liveOffice
      ? liveOffice.conversation
      : officeListEntry(
          item,
          teams.find((team) => team.id === item.teamId),
        ),
  );
  const conversation =
    conversations.find((item) => item.id === selectedId) ?? conversations[0] ?? null;
  const team = teams.find((item) => item.id === conversation?.teamId);
  const lead = team ? roleById.get(team.leadRoleId) : undefined;

  const speakerName = (speaker: string) => {
    if (speaker === USER_SPEAKER) return t("agentTeam.conv.user");
    if (speaker === LEAD_SPEAKER) return lead?.name ?? speaker;
    return roleById.get(speaker)?.name ?? speaker;
  };

  const create = async (picked: Team, workspaceUuid: string | null) => {
    setCreateError(null);
    try {
      onSelect(await createOffice(picked, t("agentTeam.conv.untitled"), workspaceUuid));
    } catch (error) {
      setCreateError(errorText(error));
    }
  };

  const newButton = (
    <NewOfficeMenu error={createError} onCreate={(picked, ws) => void create(picked, ws)} />
  );

  if (!conversation) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
        <Building2 size={TEAM_ICON_SIZE * 2} className="text-fg-subtle" />
        <p className="text-body text-fg-secondary">{t("agentTeam.conv.empty")}</p>
        <p className="text-caption text-fg-subtle">{t("agentTeam.conv.emptyHint")}</p>
        <div className="w-60">{newButton}</div>
      </div>
    );
  }

  const draft = drafts[conversation.id] ?? "";
  const setDraft = (text: string) => setDrafts((all) => ({ ...all, [conversation.id]: text }));
  const candidates = mentionTargets(conversation, roles).map((role) => {
    const member = conversation.members.find((item) => item.roleId === role.id);
    return {
      role,
      state: member?.state ?? MEMBER_STATE.IDLE,
      queued: member?.queue.length ?? 0,
    };
  });
  const openMember = conversation.members.find((member) => member.roleId === openMemberId);
  const openRole = openMemberId ? roleById.get(openMemberId) : undefined;
  const mention = (role: TeamRole) => {
    const prefix = draft && !draft.endsWith(" ") ? `${draft} ` : draft;
    setDraft(`${prefix}${MENTION_PREFIX}${role.name} `);
    setOpenMemberId(null);
  };
  const deletingIndex = offices.findIndex((item) => item.threadId === deletingId);
  const deletingOffice = deletingIndex >= 0 ? offices[deletingIndex] : undefined;
  const nextAfterDelete = (offices[deletingIndex + 1] ?? offices[deletingIndex - 1])?.threadId;
  const send = (text: string) => {
    const members = candidates.map((item) => ({ id: item.role.id, name: item.role.name }));
    const sendNow = (content: string) => sendOfficeMessage(conversation.id, content, lead, members);
    if (liveOffice?.streaming) {
      void relayToLead(conversation.id, text, sendNow);
      return;
    }
    sendNow(text);
  };
  const lastAsk = [...conversation.messages]
    .reverse()
    .find((message) => message.speaker === USER_SPEAKER && !message.relay)?.text;
  const retry =
    liveOffice?.error && !liveOffice.streaming && lastAsk ? () => send(lastAsk) : undefined;

  return (
    <div className="flex min-h-0 flex-1">
      <aside className="flex w-60 shrink-0 flex-col border-r border-line">
        {newButton}
        <OfficeList
          conversations={conversations}
          teams={teams}
          roleById={roleById}
          activeId={conversation.id}
          onSelect={onSelect}
          onDelete={setDeletingId}
          busyIds={busyIds}
        />
      </aside>

      <OfficeFloor
        conversation={conversation}
        team={team}
        roleById={roleById}
        onOpenMember={setOpenMemberId}
        project={
          office ? (
            <OfficeProjectChip
              threadId={office.threadId}
              workspaceUuid={office.workspaceUuid}
              busy={Boolean(liveOffice?.streaming)}
            />
          ) : undefined
        }
        tasks={liveOffice?.tasks ?? []}
        rounds={liveOffice?.rounds}
        streaming={Boolean(liveOffice?.streaming)}
      />

      <TeamChat
        messages={conversation.messages}
        lead={lead}
        roleById={roleById}
        candidates={candidates}
        speakerName={speakerName}
        draft={draft}
        onDraftChange={setDraft}
        onSend={send}
        threadId={conversation.id}
        relaying={Boolean(liveOffice?.streaming)}
        error={liveOffice?.error ?? null}
        onRetry={retry}
      />

      {openMember && openRole && (
        <MemberDialog
          role={openRole}
          member={openMember}
          messages={conversation.messages}
          speakerName={speakerName}
          onMention={mention}
          onClose={() => setOpenMemberId(null)}
        />
      )}

      {deletingOffice && (
        <OfficeDeleteDialog
          threadId={deletingOffice.threadId}
          title={deletingOffice.title}
          onDeleted={() => {
            setDeletingId(null);
            if (deletingOffice.threadId === conversation.id && nextAfterDelete) {
              onSelect(nextAfterDelete);
            }
          }}
          onClose={() => setDeletingId(null)}
        />
      )}
    </div>
  );
}
