import type { CSSProperties } from "react";
import { Divider } from "antd";

const DIVIDER_LINE_WIDTH_PX = 2;

const HORIZONTAL_DIVIDER_STYLE: CSSProperties = {
  borderBlockStartWidth: DIVIDER_LINE_WIDTH_PX,
};

const VERTICAL_DIVIDER_STYLE: CSSProperties = {
  borderInlineStartWidth: DIVIDER_LINE_WIDTH_PX,
};

export function AppDivider({
  orientation = "horizontal",
  wrapperClassName,
}: {
  orientation?: "horizontal" | "vertical";
  wrapperClassName?: string;
}) {
  if (orientation === "vertical") {
    return (
      <span className={wrapperClassName ?? "flex h-7 items-center py-1"}>
        <Divider orientation="vertical" className="m-0 h-full" style={VERTICAL_DIVIDER_STYLE} />
      </span>
    );
  }

  return (
    <div className={wrapperClassName ?? "px-2"}>
      <Divider className="my-0" style={HORIZONTAL_DIVIDER_STYLE} />
    </div>
  );
}
