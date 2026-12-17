import type { CSSProperties } from "react";

const PAGE_MARK_LENGTH_PX = 22;
const PAGE_MARK_COLOR = "#d9dee7";

export function PageMarginMarks({
  top,
  right,
  bottom,
  left,
}: {
  top: number;
  right: number;
  bottom: number;
  left: number;
}) {
  const base: CSSProperties = {
    position: "absolute",
    width: PAGE_MARK_LENGTH_PX,
    height: PAGE_MARK_LENGTH_PX,
    pointerEvents: "none",
  };
  const line = (horizontal: boolean): CSSProperties => ({
    position: "absolute",
    backgroundColor: PAGE_MARK_COLOR,
    width: horizontal ? PAGE_MARK_LENGTH_PX : 1,
    height: horizontal ? 1 : PAGE_MARK_LENGTH_PX,
  });
  return (
    <>
      <span style={{ ...base, left, top, transform: "translate(-100%, -100%)" }}>
        <span style={{ ...line(true), right: 0, bottom: 0 }} />
        <span style={{ ...line(false), right: 0, bottom: 0 }} />
      </span>
      <span style={{ ...base, right, top, transform: "translate(100%, -100%)" }}>
        <span style={{ ...line(true), left: 0, bottom: 0 }} />
        <span style={{ ...line(false), left: 0, bottom: 0 }} />
      </span>
      <span style={{ ...base, left, bottom, transform: "translate(-100%, 100%)" }}>
        <span style={{ ...line(true), right: 0, top: 0 }} />
        <span style={{ ...line(false), right: 0, top: 0 }} />
      </span>
      <span style={{ ...base, right, bottom, transform: "translate(100%, 100%)" }}>
        <span style={{ ...line(true), left: 0, top: 0 }} />
        <span style={{ ...line(false), left: 0, top: 0 }} />
      </span>
    </>
  );
}
