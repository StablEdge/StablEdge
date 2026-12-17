/** 通用骨架条（展示组件，不订阅 store）。 */
export function SkeletonBar({ className = "" }: { className?: string }) {
  return (
    <div className={`animate-pulse rounded-md bg-surface-hover ${className}`.trim()} aria-hidden />
  );
}
