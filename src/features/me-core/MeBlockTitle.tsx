import type { ReactNode } from "react";
import { ME_BLOCK_TITLE } from "./model-config/meConfigStyles";

/** 模型详情页的块标题；有来源时后面跟一个更浅的灰字「· 官网 / 手填 / 服务商列表」，不加底色。 */
export function MeBlockTitle({
  note,
  end,
  children,
}: {
  note: string | null;
  /** 标题行最右边的控件（价格块的币种）。 */
  end?: ReactNode;
  children: ReactNode;
}) {
  return (
    // 标题和来源灰字包在一起：ME_BLOCK_TITLE 是两端对齐，只有一个子项时灰字会被推到最右。
    <div className={ME_BLOCK_TITLE}>
      <span className="flex min-w-0 items-center gap-2">
        {children}
        {note ? (
          <span className="text-caption font-normal text-fg-subtle" data-testid="me-block-source">
            · {note}
          </span>
        ) : null}
      </span>
      {end ? <span className="font-normal">{end}</span> : null}
    </div>
  );
}
