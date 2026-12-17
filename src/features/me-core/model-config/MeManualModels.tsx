import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, X } from "../../../shared/ui/icons";
import { ME_INPUT, ME_INPUT_END, ME_MONO } from "./meConfigStyles";
import type { MeSuggestedModel } from "./mePresetTypes";

/** 手填模型：输入上游模型名，回车加一个；有预设候选时列在下面，点一下就加。不另起带边框的卡片。 */
export function MeManualModels({
  manual,
  suggestions,
  onAdd,
  onRemove,
}: {
  manual: string[];
  suggestions: MeSuggestedModel[];
  onAdd: (name: string) => void;
  onRemove: (name: string) => void;
}) {
  const { t } = useTranslation("settings");
  const [draft, setDraft] = useState("");
  const pending = suggestions.filter((item) => !manual.includes(item.id));
  const commit = () => {
    const name = draft.trim();
    if (!name) return;
    onAdd(name);
    setDraft("");
  };

  return (
    <>
      <div className="relative">
        <input
          className={`${ME_INPUT} ${ME_MONO} pr-20`}
          placeholder={t("meCore.cfg.manual.placeholder")}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              commit();
            }
          }}
          data-testid="me-manual-model-input"
        />
        <span className={ME_INPUT_END}>{t("meCore.cfg.manual.enter")}</span>
      </div>
      {manual.length ? (
        <div className="flex flex-wrap gap-2">
          {manual.map((name) => (
            <span
              key={name}
              className="inline-flex h-8 items-center gap-2 rounded-lg bg-chat-inset pl-3 pr-2 text-fg"
            >
              <span className={ME_MONO}>{name}</span>
              <button
                type="button"
                className="text-fg-subtle hover:text-fg"
                onClick={() => onRemove(name)}
                aria-label={t("meCore.cfg.manual.remove", { name })}
              >
                <X size={14} />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      {pending.length ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-caption text-fg-subtle">{t("meCore.cfg.manual.suggested")}</span>
          {pending.map((item) => (
            <button
              key={item.id}
              type="button"
              className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-fg-secondary hover:bg-chat-inset"
              onClick={() => onAdd(item.id)}
            >
              <Plus size={14} />
              <span className={ME_MONO}>{item.id}</span>
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}
