import { useId, type ReactNode } from "react";
import { ListEditor } from "../../../../shared/ui/ListEditor";
import { entriesFromText, entriesToText } from "../../../../shared/ui/listEditorItems";

/**
 * 一行一条的名单（白名单、bot 名单、仓库、群 id）：逐条添加、就地编辑，粘贴多行一次加入。
 * 对外仍是换行分隔的字符串，保存时再由 `parseList` 规整。
 */
export function IssueIntakeListField({
  label,
  hint,
  value,
  onChange,
  placeholder,
}: {
  label: ReactNode;
  hint?: ReactNode;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  const labelId = useId();
  return (
    <div className="space-y-1 px-4 py-3">
      <span id={labelId} className="block text-body font-medium text-fg">
        {label}
      </span>
      {hint ? <span className="block text-caption text-fg-muted">{hint}</span> : null}
      <ListEditor
        monospace
        ariaLabelledBy={labelId}
        placeholder={placeholder}
        value={entriesFromText(value)}
        onChange={(items) => onChange(entriesToText(items))}
      />
    </div>
  );
}
