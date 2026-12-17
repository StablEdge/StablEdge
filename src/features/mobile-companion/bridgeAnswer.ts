/** 手机对提问卡的回答 → 桌面提问卡提交的 JSON（从 snapshot.ts 拆出，纯函数）。 */
import type { MobileQuestion } from "./snapshot";

/** 把多题的回答拼成桌面提问卡同一形状的 JSON（`AskQuestionCard.handleSubmit`）。 */
export function answerPayload(
  questions: readonly MobileQuestion[],
  answer: unknown,
): string | null {
  // 手机可以只回一个字符串（单题），也可以按题回 `{ [question_id]: string | string[] }`。
  const byId: Record<string, string[] | string> =
    typeof answer === "string"
      ? { [questions[0]?.id ?? "q1"]: answer }
      : answer && typeof answer === "object" && !Array.isArray(answer)
        ? (answer as Record<string, string[] | string>)
        : {};
  const list = questions.length > 0 ? questions : [{ id: "q1", options: [] as string[] }];
  const answers = list.map((question) => {
    const value = byId[question.id];
    const picked = Array.isArray(value)
      ? value.map(String)
      : typeof value === "string"
        ? [value]
        : [];
    const selected = picked.filter((item) => question.options.includes(item));
    const freeText = picked
      .filter((item) => !question.options.includes(item))
      .join("\n")
      .trim();
    return { question_id: question.id, selected, free_text: freeText };
  });
  if (answers.some((item) => item.selected.length === 0 && !item.free_text)) return null;
  return JSON.stringify({ answers });
}
