/** 成员工作进度：原生 `<progress>`，颜色走 `accent-success`，不写内联宽度。 */
export function ProgressBar({ value, label }: { value: number; label: string }) {
  return (
    <div className="mt-2">
      <div className="mb-1 flex justify-between text-micro text-fg-subtle">
        <span>{label}</span>
        <span>{value}%</span>
      </div>
      <progress
        max={100}
        value={value}
        aria-label={label}
        className="h-1.5 w-full accent-success"
      />
    </div>
  );
}
