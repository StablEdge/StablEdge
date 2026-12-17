/**
 * 卡片网格的加载骨架：与真卡片同外框、同排布，数据到了原地替换，页面不跳动。
 *
 * 外框 class 由调用方传入真卡片自己的那一份，骨架才和真卡片一样高。
 */

const BAR = "animate-pulse rounded-md bg-surface-hover";

export type CardSkeletonFooter = "buttons" | "icons" | "none";

export function CardSkeleton({
  frameClassName,
  leading = false,
  footer = "buttons",
}: {
  frameClassName: string;
  /** 标题左侧有图标块（插件、远端控制账号）。 */
  leading?: boolean;
  /** 底部操作区：文字按钮、图标按钮或没有。 */
  footer?: CardSkeletonFooter;
}) {
  return (
    <div className={frameClassName} aria-hidden data-testid="card-skeleton">
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            {leading && <div className={`${BAR} h-9 w-9 shrink-0 rounded-xl`} />}
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className={`${BAR} h-3.5 w-1/2`} />
              {leading && <div className={`${BAR} h-2.5 w-1/3`} />}
            </div>
          </div>
          <div className={`${BAR} h-4 w-11 shrink-0 rounded-full`} />
        </div>
        <div className="space-y-2">
          <div className={`${BAR} h-2.5 w-full`} />
          <div className={`${BAR} h-2.5 w-3/4`} />
        </div>
      </div>
      {footer === "buttons" && (
        <div className="mt-4 flex items-center justify-end gap-2">
          <div className={`${BAR} mr-auto h-4 w-10`} />
          <div className={`${BAR} h-7 w-16 rounded-lg`} />
          <div className={`${BAR} h-7 w-16 rounded-lg`} />
        </div>
      )}
      {footer === "icons" && (
        <div className="mt-4 flex items-center justify-end gap-2">
          <div className={`${BAR} h-8 w-8 rounded-lg`} />
          <div className={`${BAR} h-8 w-8 rounded-lg`} />
          <div className={`${BAR} h-8 w-8 rounded-lg`} />
        </div>
      )}
    </div>
  );
}

export function CardSkeletonGrid({
  count,
  gridClassName,
  ...card
}: {
  count: number;
  gridClassName: string;
  frameClassName: string;
  leading?: boolean;
  footer?: CardSkeletonFooter;
}) {
  return (
    <div className={gridClassName} role="status" aria-busy="true">
      {Array.from({ length: count }, (_, index) => (
        <CardSkeleton key={index} {...card} />
      ))}
    </div>
  );
}
