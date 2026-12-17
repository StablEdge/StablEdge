import type { UserQuestionSpec } from "../../../entities/chat/types";

/** 与 sidecar `ask_user_tool.SECRET_ENV_GRANTED` 对齐的确认标记。 */
export const SECRET_ENV_GRANTED = "secret_env_granted";

/** 授权类卡片（代码托管令牌 / SSH 主机）的共同入参。 */
export type GrantCardProps = {
  questionId: string;
  spec: UserQuestionSpec;
  answer?: string;
  answerExpired?: boolean;
  /** sidecar 给的等待时长；0 / 缺省为不限时。 */
  timeoutSeconds?: number;
  timeoutCategory?: string;
  onSubmit: (questionId: string, answer: string) => void;
};

/** 已作答卡片里存下的确认标记（第一题第一项）。 */
export function storedStatus(answer: string | undefined): string {
  if (!answer) return "";
  try {
    const payload = JSON.parse(answer) as { answers?: Array<{ selected?: string[] }> };
    return payload.answers?.[0]?.selected?.[0] ?? "";
  } catch {
    return "";
  }
}

/** 只含确认标记的作答 JSON（不带任何自由文本）。 */
export function markerAnswer(specId: string, marker: string): string {
  return JSON.stringify({ answers: [{ question_id: specId, selected: [marker], free_text: "" }] });
}
