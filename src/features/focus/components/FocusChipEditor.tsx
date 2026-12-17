import { useState } from "react";
import { Plus, X } from "../../../shared/ui/icons";
import { addKeyword, MAX_TERMINAL_KEYWORD_CHARS } from "../focusTerminals";

/** 一串可删可加的词（报错关键词、忽略行）。`dimmed` 时词还在但不生效。 */
export function FocusChipEditor({
  words,
  dimmed = false,
  addLabel,
  removeLabel,
  onChange,
}: {
  words: string[];
  dimmed?: boolean;
  addLabel: string;
  removeLabel: (word: string) => string;
  onChange: (words: string[]) => void;
}) {
  const [draft, setDraft] = useState("");
  const commit = () => {
    if (draft.trim()) onChange(addKeyword(words, draft));
    setDraft("");
  };

  return (
    <>
      {words.map((word) => (
        <span
          key={word}
          className={`flex items-center gap-0.5 rounded-full border border-line px-1.5 font-mono ${
            dimmed ? "text-fg-subtle" : "text-fg"
          }`}
        >
          {word}
          <button
            type="button"
            onClick={() => onChange(words.filter((w) => w !== word))}
            aria-label={removeLabel(word)}
            className="text-fg-subtle hover:text-fg"
          >
            <X size={10} />
          </button>
        </span>
      ))}
      <span className="flex items-center gap-0.5 rounded-full border border-dashed border-line px-1.5">
        <Plus size={10} className="text-fg-subtle" />
        <input
          value={draft}
          maxLength={MAX_TERMINAL_KEYWORD_CHARS}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            }
          }}
          placeholder={addLabel}
          aria-label={addLabel}
          className="w-16 bg-transparent font-mono text-fg outline-none placeholder:text-fg-subtle"
        />
      </span>
    </>
  );
}
