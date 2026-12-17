import { useTranslation } from "react-i18next";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import {
  TEAM_EXPERIENCE_NOT_FOUND,
  TEAM_KNOWLEDGE_FULL,
  TEAM_KNOWLEDGE_NOT_FOUND,
  TEAM_KNOWLEDGE_TOO_LARGE,
  TEAM_ROLE_MEMORY_NOT_FOUND,
} from "./constants";
import { useTeamLibraryStore } from "./teamLibraryStore";

/** 宿主拒绝保存时的错误码对应的提示；没列出的走通用提示。 */
const TEAM_ERROR_KEY: Record<string, string> = {
  [ERROR_CODE.TEAM_STORE_FAILED]: "agentTeam.error.storeFailed",
  [ERROR_CODE.TEAM_INVALID_INPUT]: "agentTeam.error.invalidInput",
  [ERROR_CODE.TEAM_NAME_REQUIRED]: "agentTeam.error.nameRequired",
  [ERROR_CODE.TEAM_TEXT_TOO_LONG]: "agentTeam.error.textTooLong",
  [ERROR_CODE.TEAM_TOOL_NOT_ALLOWED]: "agentTeam.error.toolNotAllowed",
  [ERROR_CODE.TEAM_ROLE_NOT_FOUND]: "agentTeam.error.roleNotFound",
  [ERROR_CODE.TEAM_NOT_FOUND]: "agentTeam.error.teamNotFound",
  [ERROR_CODE.TEAM_TOO_LARGE]: "agentTeam.error.tooLarge",
  [ERROR_CODE.TEAM_TOO_SMALL]: "agentTeam.error.tooSmall",
  [ERROR_CODE.TEAM_LEAD_IN_MEMBERS]: "agentTeam.error.leadInMembers",
  [ERROR_CODE.TEAM_DUPLICATE_MEMBER]: "agentTeam.error.duplicateMember",
  [ERROR_CODE.TEAM_BUDGET_OUT_OF_RANGE]: "agentTeam.error.budgetOutOfRange",
  [ERROR_CODE.TEAM_HAS_CONVERSATIONS]: "agentTeam.error.hasConversations",
  [ERROR_CODE.TEAM_CONVERSATION_NOT_FOUND]: "agentTeam.error.conversationNotFound",
  [ERROR_CODE.TEAM_CONVERSATION_CONFLICT]: "agentTeam.error.conversationConflict",
  [ERROR_CODE.TEAM_MEMBER_NOT_FOUND]: "agentTeam.error.memberNotFound",
  [ERROR_CODE.TEAM_CONVERSATION_BUSY]: "agentTeam.project.busy",
  [ERROR_CODE.TEAM_WORKSPACE_NOT_FOUND]: "agentTeam.project.missing",
  [TEAM_ROLE_MEMORY_NOT_FOUND]: "agentTeam.memory.missing",
  [TEAM_EXPERIENCE_NOT_FOUND]: "agentTeam.experience.missing",
  [TEAM_KNOWLEDGE_TOO_LARGE]: "agentTeam.knowledge.tooLarge",
  [TEAM_KNOWLEDGE_FULL]: "agentTeam.knowledge.full",
  [TEAM_KNOWLEDGE_NOT_FOUND]: "agentTeam.knowledge.missing",
};

const GENERIC_KEY = "agentTeam.error.generic";

export function teamErrorKey(error: unknown): string {
  return (CommandError.is(error) && TEAM_ERROR_KEY[error.code]) || GENERIC_KEY;
}

/** 团队域错误码的提示；不是团队错误时为 `undefined`，由调用方用原始消息。 */
export function teamErrorKeyOf(code: string): string | undefined {
  return TEAM_ERROR_KEY[code];
}

/** 把保存失败的错误翻成给用户看的一句话，上限数字取自宿主策略。 */
export function useTeamErrorText(): (error: unknown) => string {
  const { t } = useTranslation("pages");
  const policy = useTeamLibraryStore((state) => state.policy);
  return (error) =>
    t(teamErrorKey(error), {
      maxPeople: policy?.maxPeople,
      minMembers: policy?.minMembers,
    });
}
