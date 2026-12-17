import { describe, expectTypeOf, it } from "vitest";
import { cellPaneRect, rangeRects, toPaneRect, type XlsxPaneView } from "../canvas/viewport";
import type { XlsxPane, XlsxPaneRect, XlsxRect } from "./gridPane";
import type {
  XlsxPane as GridXlsxPane,
  XlsxPaneRect as GridXlsxPaneRect,
  XlsxRect as GridXlsxRect,
} from "./gridTypes";

/** 窗格与矩形类型下沉到 ui/gridPane（纯类型，无运行期代码），断开 gridTypes ↔ canvas/viewport 的循环。 */
describe("窗格几何类型下沉为叶子模块", () => {
  it("gridTypes 仍按原名导出同一组类型", () => {
    expectTypeOf<GridXlsxPane>().toEqualTypeOf<XlsxPane>();
    expectTypeOf<GridXlsxRect>().toEqualTypeOf<XlsxRect>();
    expectTypeOf<GridXlsxPaneRect>().toEqualTypeOf<XlsxPaneRect>();
    expectTypeOf<XlsxPane>().toEqualTypeOf<"topLeft" | "top" | "left" | "main">();
    expectTypeOf<XlsxPaneRect>().toEqualTypeOf<XlsxRect & { pane: XlsxPane }>();
  });

  it("视口几何的返回值仍是同一组类型", () => {
    expectTypeOf<XlsxPaneView["pane"]>().toEqualTypeOf<XlsxPane>();
    expectTypeOf<XlsxPaneView["rect"]>().toEqualTypeOf<XlsxRect>();
    expectTypeOf(toPaneRect).returns.toEqualTypeOf<XlsxRect>();
    expectTypeOf(rangeRects).returns.toEqualTypeOf<XlsxPaneRect[]>();
    expectTypeOf(cellPaneRect).returns.toEqualTypeOf<XlsxPaneRect | null>();
  });
});
