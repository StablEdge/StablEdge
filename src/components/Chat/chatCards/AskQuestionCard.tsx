import { useState, type Dispatch, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { CheckCircle2, MessageCircleQuestion, PenLine, TimerOff } from "../../../shared/ui/icons";
import type {
  UserQuestionAnswer,
  UserQuestionOption,
  UserQuestionSpec,
} from "../../../entities/chat/types";
import { OptionCopyButton, OptionMark } from "./AskQuestionOptionParts";
import { renderSpecialQuestionCard } from "./questionDecisionKinds";
import { askQuestionFooter, type AskQuestionFooterState } from "./AskQuestionFooter";
import { QuestionSourceFrame } from "./QuestionSourceLabel";
import type { QuestionSource } from "../../../entities/chat/questionSource";
import {
  DecisionCard,
  useDeadlineChip,
  type DecisionStatus,
} from "../../../features/chat/decision-card";
import {
  CHAT_BLOCK_ICON_SIZE,
  CHAT_FIELD_WRAP_CLASS,
  CHAT_HINT_TAG_CLASS,
  CHAT_NUMBER_BADGE_CLASS,
  CHAT_OPTION_CLASS,
  CHAT_OPTION_SELECTED_CLASS,
} from "../../../features/chat/surface/chatSurfaceStyles";
import { localizeModKeyText } from "../../../i18n/modKey";

function parseStoredAnswers(
  answer: string | undefined,
  questions: UserQuestionSpec[],
): Record<string, UserQuestionAnswer> {
  if (!answer) return {};
  try {
    const payload = JSON.parse(answer) as {
      answers?: Array<{ question_id?: string; selected?: string[]; free_text?: string }>;
    };
    if (Array.isArray(payload.answers)) {
      return Object.fromEntries(
        payload.answers.map((item) => [
          String(item.question_id ?? ""),
          {
            questionId: String(item.question_id ?? ""),
            selected: Array.isArray(item.selected) ? item.selected.map(String) : [],
            freeText: String(item.free_text ?? ""),
          },
        ]),
      );
    }
  } catch {
    // Legacy answers were comma-separated labels for one question. 退役：最早 0.5.0。
  }
  const firstId = questions[0]?.id;
  return firstId
    ? {
        [firstId]: {
          questionId: firstId,
          selected: answer.split(", ").filter(Boolean),
          freeText: "",
        },
      }
    : {};
}

type AskQuestionCardProps = Parameters<typeof AskQuestionCardBody>[0];

/** 提问卡；子代理 / Team 成员发来的带 `source`，卡片上方标明是谁问的。 */
export function AskQuestionCard({
  source,
  ...props
}: AskQuestionCardProps & { source?: QuestionSource }) {
  return (
    <QuestionSourceFrame source={source}>
      <AskQuestionCardBody {...props} />
    </QuestionSourceFrame>
  );
}

function AskQuestionCardBody({
  questionId,
  question,
  options,
  allowMultiple,
  questions,
  answer,
  answerExpired,
  answerForwarded,
  canForwardExpired,
  timeoutSeconds,
  // 旧版 sidecar 或历史卡片不带类别；询问卡（含账号密码、密钥）默认都归"询问卡片"。
  timeoutCategory = "ask_user",
  onSubmit,
}: {
  questionId: string;
  question?: string;
  options?: UserQuestionOption[];
  allowMultiple?: boolean;
  questions?: UserQuestionSpec[];
  answer?: string;
  answerExpired?: boolean;
  answerForwarded?: boolean;
  /** 失效后仍可作答：提交时由调用方把回答改作新消息发出。 */
  canForwardExpired?: boolean;
  /** sidecar 给的等待时长；0 / 缺省为不限时。 */
  timeoutSeconds?: number;
  timeoutCategory?: string;
  onSubmit: (questionId: string, answer: string) => void;
}) {
  const { t } = useTranslation("chat");
  const normalizedQuestions =
    questions && questions.length > 0
      ? questions
      : [
          {
            id: "q1",
            question: question ?? "",
            options: options ?? [],
            allowMultiple: !!allowMultiple,
          },
        ];
  const [selectedByQuestion, setSelectedByQuestion] = useState<Record<string, Set<string>>>({});
  const [textByQuestion, setTextByQuestion] = useState<Record<string, string>>({});

  // 接入 / 账号密码 / 密钥类走专用卡（只回确认标记），其余落普通表单。
  const special = renderSpecialQuestionCard(normalizedQuestions, {
    questionId,
    answer,
    answerExpired,
    timeoutSeconds,
    timeoutCategory,
    onSubmit,
  });
  if (special) return special;

  return (
    <AskQuestionForm
      questionId={questionId}
      normalizedQuestions={normalizedQuestions}
      answer={answer}
      answerExpired={answerExpired}
      answerForwarded={answerForwarded}
      canForwardExpired={canForwardExpired}
      timeoutSeconds={timeoutSeconds}
      timeoutCategory={timeoutCategory}
      onSubmit={onSubmit}
      selectedByQuestion={selectedByQuestion}
      setSelectedByQuestion={setSelectedByQuestion}
      textByQuestion={textByQuestion}
      setTextByQuestion={setTextByQuestion}
      t={t}
    />
  );
}

function AskQuestionForm({
  questionId,
  normalizedQuestions,
  answer,
  answerExpired,
  answerForwarded,
  canForwardExpired,
  timeoutSeconds,
  timeoutCategory,
  onSubmit,
  selectedByQuestion,
  setSelectedByQuestion,
  textByQuestion,
  setTextByQuestion,
  t,
}: {
  questionId: string;
  normalizedQuestions: UserQuestionSpec[];
  answer?: string;
  answerExpired?: boolean;
  answerForwarded?: boolean;
  canForwardExpired?: boolean;
  timeoutSeconds?: number;
  timeoutCategory?: string;
  onSubmit: (questionId: string, answer: string) => void;
  selectedByQuestion: Record<string, Set<string>>;
  setSelectedByQuestion: Dispatch<SetStateAction<Record<string, Set<string>>>>;
  textByQuestion: Record<string, string>;
  setTextByQuestion: Dispatch<SetStateAction<Record<string, string>>>;
  t: TFunction<"chat">;
}) {
  const answered = !!answer;
  const storedAnswers = parseStoredAnswers(answer, normalizedQuestions);
  const pending = !answered && !answerExpired;
  const forwardable = !!answerExpired && !answered && !!canForwardExpired;
  const locked = answered || (!!answerExpired && !forwardable);
  const { chip } = useDeadlineChip({
    seconds: timeoutSeconds,
    category: timeoutCategory,
    active: pending,
    fullTextKey: "question.timeoutRemaining",
  });

  const toggle = (item: UserQuestionSpec, label: string) => {
    if (locked) return;
    setSelectedByQuestion((prev) => {
      const next = new Set(prev[item.id] ?? []);
      if (item.allowMultiple) {
        if (next.has(label)) next.delete(label);
        else next.add(label);
      } else {
        next.clear();
        next.add(label);
      }
      return { ...prev, [item.id]: next };
    });
  };

  const hasAnswer = (item: UserQuestionSpec) =>
    (selectedByQuestion[item.id]?.size ?? 0) > 0 || !!textByQuestion[item.id]?.trim();
  const canSubmit =
    normalizedQuestions.length > 0 && normalizedQuestions.every((item) => hasAnswer(item));

  const handleSubmit = () => {
    if (!canSubmit) return;
    onSubmit(
      questionId,
      JSON.stringify({
        answers: normalizedQuestions.map((item) => ({
          question_id: item.id,
          selected: [...(selectedByQuestion[item.id] ?? [])],
          free_text: textByQuestion[item.id]?.trim() ?? "",
        })),
      }),
    );
  };

  const multi = normalizedQuestions.length > 1;
  const answeredCount = normalizedQuestions.filter((item) => hasAnswer(item)).length;
  const missing = normalizedQuestions.length - answeredCount;
  const footerState: AskQuestionFooterState = answerForwarded
    ? "forwarded"
    : forwardable
      ? "forwardable"
      : answerExpired
        ? "expired"
        : answered
          ? "answered"
          : "pending";
  const status: DecisionStatus = answerForwarded
    ? "forwarded"
    : answerExpired
      ? "expired"
      : answered
        ? "answered"
        : "waiting";
  const HeaderIcon = answerExpired ? TimerOff : answered ? CheckCircle2 : MessageCircleQuestion;
  const footer = askQuestionFooter({
    state: footerState,
    pendingHint:
      missing > 0
        ? multi
          ? t("question.missing", { count: missing })
          : t("question.pickOrType")
        : localizeModKeyText(t("question.submitShortcut")),
    canSubmit,
    onSubmit: handleSubmit,
    t,
  });

  return (
    <DecisionCard
      icon={<HeaderIcon size={CHAT_BLOCK_ICON_SIZE} />}
      title={answerExpired ? t("question.expired") : t("question.title")}
      meta={
        pending && multi ? (
          <span className="font-mono text-micro text-fg-muted tabular-nums">
            {t("question.progress", { done: answeredCount, total: normalizedQuestions.length })}
          </span>
        ) : undefined
      }
      status={status}
      deadline={chip}
      timeoutCategory={timeoutCategory}
      timeoutExpired={!!answerExpired || !!answerForwarded}
      hideFooter={footerState === "answered"}
      footerHint={footer.footerHint}
      trailingActions={footer.trailingActions}
      testId="ask-question-card"
    >
      <div className="px-4">
        {normalizedQuestions.map((item, index) => {
          const stored = storedAnswers[item.id];
          const freeText = answered ? (stored?.freeText ?? "") : (textByQuestion[item.id] ?? "");
          return (
            <div key={item.id} className="space-y-2 py-3">
              <div className="flex items-start gap-2">
                {multi && <span className={`mt-0.5 ${CHAT_NUMBER_BADGE_CLASS}`}>{index + 1}</span>}
                <div className="min-w-0 flex-1 text-body font-medium leading-relaxed text-fg">
                  {item.question}
                  {item.allowMultiple && (
                    <span className={`ml-2 ${CHAT_HINT_TAG_CLASS}`}>
                      {t("question.multipleHint", { defaultValue: "可多选" })}
                    </span>
                  )}
                </div>
              </div>
              {item.options.length > 0 && (
                <div
                  role="group"
                  aria-label={item.question}
                  aria-multiselectable={item.allowMultiple}
                  className="space-y-1"
                >
                  {item.options.map((opt) => {
                    const isSelected = !!(answered
                      ? stored?.selected.includes(opt.label)
                      : selectedByQuestion[item.id]?.has(opt.label));
                    return (
                      <div key={opt.label} className="relative">
                        <button
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => toggle(item, opt.label)}
                          disabled={locked}
                          className={`group flex w-full items-start gap-2.5 py-2 pr-10 pl-3 text-left ${
                            isSelected ? CHAT_OPTION_SELECTED_CLASS : CHAT_OPTION_CLASS
                          } ${locked ? "cursor-default" : "cursor-pointer"} ${
                            locked && !isSelected ? "opacity-50" : ""
                          }`}
                        >
                          <OptionMark checked={isSelected} multiple={item.allowMultiple} />
                          <span className="min-w-0 flex-1">
                            <span className="block text-body text-fg">{opt.label}</span>
                            {opt.description && (
                              <span className="mt-0.5 block text-caption text-fg-muted">
                                {opt.description}
                              </span>
                            )}
                          </span>
                        </button>
                        <OptionCopyButton text={optionCopyText(opt)} t={t} />
                      </div>
                    );
                  })}
                </div>
              )}
              {(!locked || freeText) && (
                <div className={CHAT_FIELD_WRAP_CLASS}>
                  <PenLine size={CHAT_BLOCK_ICON_SIZE} className="mt-1 shrink-0 text-fg-subtle" />
                  <textarea
                    rows={1}
                    value={freeText}
                    onChange={(event) =>
                      setTextByQuestion((prev) => ({ ...prev, [item.id]: event.target.value }))
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                        event.preventDefault();
                        handleSubmit();
                      }
                    }}
                    disabled={locked}
                    aria-label={`${item.question} - ${t("question.customInput")}`}
                    placeholder={
                      item.options.length > 0
                        ? t("question.customPlaceholder")
                        : t("question.freePlaceholder")
                    }
                    className="max-h-40 min-h-6 w-full resize-none bg-transparent text-body leading-relaxed text-fg outline-none [field-sizing:content] placeholder:text-fg-subtle disabled:cursor-default"
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </DecisionCard>
  );
}

function optionCopyText(option: UserQuestionOption): string {
  const description = option.description?.trim();
  return description ? `${option.label}:${description}` : option.label;
}
