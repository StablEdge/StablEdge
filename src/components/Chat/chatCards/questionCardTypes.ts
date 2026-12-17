/**
 * 专用提问卡的入参类型。单独成文件、只依赖实体类型：团队版模块表（`flavor/teamTables*.types.ts`）
 * 要引用它，从 `questionDecisionKinds.tsx` 取会把整张卡片分发表拉进依赖环。
 */
import type { UserQuestionSpec } from "../../../entities/chat/types";

/** 专用提问卡共用的入参（与各卡片组件的 props 一致，`spec` 由分发时挑出）。 */
export type SpecialCardProps = {
  questionId: string;
  answer?: string;
  answerExpired?: boolean;
  timeoutSeconds?: number;
  timeoutCategory?: string;
  onSubmit: (questionId: string, answer: string) => void;
};

export type QuestionCardInput = SpecialCardProps & { spec: UserQuestionSpec };
