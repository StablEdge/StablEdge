import type { ChatLayoutOption } from "../chat/wide-column/chatLayoutOptions";
import {
  CHAT_LAYOUT_CHOICE_ACTIVE_CLASS,
  CHAT_LAYOUT_CHOICE_CLASS,
  CHAT_LAYOUT_CHOICE_GROUP_CLASS,
} from "./layoutMenuStyles";

interface ChatLayoutChoiceGroupProps<T extends string> {
  label: string;
  value: T;
  options: ChatLayoutOption<T>[];
  onChange: (value: T) => void;
}

/** 「对话布局」分区里的一组单选：一排等分的分段选项，文字不换行，放不下截断、悬停看全文。 */
export function ChatLayoutChoiceGroup<T extends string>({
  label,
  value,
  options,
  onChange,
}: ChatLayoutChoiceGroupProps<T>) {
  return (
    <div role="radiogroup" aria-label={label} className={CHAT_LAYOUT_CHOICE_GROUP_CLASS}>
      {options.map((option) => {
        const checked = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={checked}
            className={`${CHAT_LAYOUT_CHOICE_CLASS} ${checked ? CHAT_LAYOUT_CHOICE_ACTIVE_CLASS : ""}`}
            style={option.fontFamily ? { fontFamily: option.fontFamily } : undefined}
            title={option.label}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
