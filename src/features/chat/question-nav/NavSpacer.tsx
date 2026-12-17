import { NAV_SPACER_TEST_ID } from "./navVirtualConstants";

/** 窗口外的行留下的占位：不做滚动锚点（index.css），高度见 navSpacers。 */
export function NavSpacer({ height }: { height: number }) {
  if (height <= 0) return null;
  return (
    <div
      className="sd-questionNav-spacer"
      data-testid={NAV_SPACER_TEST_ID}
      style={{ height }}
      aria-hidden
    />
  );
}
