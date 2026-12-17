import type { ReactNode } from "react";
import { FieldHint } from "./FieldHint";

/** 账号详情里一个带标题（和可选说明图标）的字段块。 */
export function DetailField({
  label,
  hint,
  aside,
  wide = false,
  children,
}: {
  label: string;
  hint?: string;
  /** 标题行右端的一句状态（如凭据是否已录入）。 */
  aside?: ReactNode;
  /** 在两栏网格里占满一整行。 */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <section className={wide ? "sm:col-span-2" : undefined}>
      <div className="mb-1.5 flex items-center gap-1.5">
        <h4 className="text-caption font-medium text-fg-secondary">{label}</h4>
        {hint && <FieldHint text={hint} />}
        {aside && <span className="ml-auto text-caption text-fg-subtle">{aside}</span>}
      </div>
      {children}
    </section>
  );
}

/** 设置行标题后跟一个说明图标。 */
export function TitleWithHint({ label, hint }: { label: string; hint: string }) {
  return (
    <span className="flex items-center gap-1.5">
      {label}
      <FieldHint text={hint} />
    </span>
  );
}
