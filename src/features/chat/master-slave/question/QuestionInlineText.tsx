import { useMemo } from "react";
import { openExternal } from "../../../../platform/shell";
import { logger } from "../../../../platform/log";
import { parseInline } from "./inlineText";
import { QUESTION_INLINE_CODE_CLASS, QUESTION_LINK_CLASS } from "./constants";

export interface QuestionInlineTextProps {
  text: string;
  className: string;
}

/** 问题标题 / 正文：保留换行，只渲染行内代码与链接（链接用系统浏览器打开）。 */
export function QuestionInlineText({ text, className }: QuestionInlineTextProps) {
  const parts = useMemo(() => parseInline(text), [text]);
  return (
    <p className={className}>
      {parts.map((part, index) => {
        if (part.kind === "code") {
          return (
            <code key={index} className={QUESTION_INLINE_CODE_CLASS}>
              {part.value}
            </code>
          );
        }
        if (part.kind === "link") {
          return (
            <a
              key={index}
              href={part.value}
              className={QUESTION_LINK_CLASS}
              onClick={(event) => {
                event.preventDefault();
                void openExternal(part.value).catch((error: unknown) =>
                  logger.warn("open question link failed:", error),
                );
              }}
            >
              {part.value}
            </a>
          );
        }
        return <span key={index}>{part.value}</span>;
      })}
    </p>
  );
}
