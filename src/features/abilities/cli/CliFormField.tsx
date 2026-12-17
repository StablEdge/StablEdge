import type { ReactNode } from "react";

export interface CliFormFieldProps {
  label: string;
  hint?: string;
  /** 校验不通过时的提示，用危险色显示在输入框下方。 */
  error?: string;
  children: ReactNode;
}

/** CLI 表单的一行字段：标签、输入控件、说明与校验提示。 */
export function CliFormField({ label, hint, error, children }: CliFormFieldProps) {
  return (
    <label className="block space-y-1">
      <span className="text-caption text-fg-muted">{label}</span>
      {children}
      {hint && <span className="block text-micro text-fg-subtle">{hint}</span>}
      {error && (
        <span role="alert" className="block text-micro text-danger">
          {error}
        </span>
      )}
    </label>
  );
}
