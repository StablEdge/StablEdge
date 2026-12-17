import { describe, expect, it } from "vitest";

import { formatDocxDatePicture } from "../../ui/docxFieldDates";

// 2026-03-05 14:07:09（周四），本地时间。
const AT = new Date(2026, 2, 5, 14, 7, 9);

describe("DATE / TIME 域的 \\@ 图样", () => {
  it("年月日：中文字面原样输出，M / MM / yy / yyyy", () => {
    expect(formatDocxDatePicture(AT, "yyyy年M月d日")).toBe("2026年3月5日");
    expect(formatDocxDatePicture(AT, "MM/dd/yy")).toBe("03/05/26");
    expect(formatDocxDatePicture(AT, "yy.MM.dd")).toBe("26.03.05");
  });

  it("月份与星期名、单引号字面", () => {
    expect(formatDocxDatePicture(AT, "d'. 'MMM yy")).toBe("5. Mar 26");
    expect(formatDocxDatePicture(AT, "dddd, MMMM d")).toBe("Thursday, March 5");
    expect(formatDocxDatePicture(AT, "ddd")).toBe("Thu");
  });

  it("时分秒：H 二十四小时制、h 十二小时制、m 分、上下午", () => {
    expect(formatDocxDatePicture(AT, "HH:mm:ss")).toBe("14:07:09");
    expect(formatDocxDatePicture(AT, "h:mm AM/PM")).toBe("2:07 PM");
    expect(formatDocxDatePicture(AT, "hh:mm am/pm")).toBe("02:07 pm");
    expect(formatDocxDatePicture(new Date(2026, 0, 1, 0, 5), "h:m A/P")).toBe("12:5 A");
  });
});
