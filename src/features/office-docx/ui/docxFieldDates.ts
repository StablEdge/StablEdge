/**
 * DATE / TIME 域按 \@ 图样排出当前时刻（WPS 实测：打开 / 导出时按当时的时刻重算，f2_fld_misc）。
 * 图样规则同 Word：M / MM / MMM / MMMM 月，d / dd / ddd / dddd 日与星期，y / yy 两位年、yyy 以上四位年，
 * h / hh 十二小时制、H / HH 二十四小时制，m / mm 分，s / ss 秒，AM/PM、am/pm、A/P、a/p 上下午；
 * 单引号里的原样输出，其余字符（含中文的年月日）原样输出。月份 / 星期名用英文（与域语言无关的缺省）。
 */

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ABBREVIATED = 3;
const TOKEN_RE = /'[^']*'|AM\/PM|am\/pm|A\/P|a\/p|M+|d+|y+|h+|H+|m+|s+|[\s\S]/g;

const pad2 = (value: number) => String(value).padStart(2, "0");

function meridiem(token: string, hours: number): string {
  const pm = hours >= 12;
  if (token === "AM/PM") return pm ? "PM" : "AM";
  if (token === "am/pm") return pm ? "pm" : "am";
  if (token === "A/P") return pm ? "P" : "A";
  return pm ? "p" : "a";
}

function tokenText(token: string, date: Date): string {
  const hours = date.getHours();
  const hours12 = hours % 12 || 12;
  const n = token.length;
  switch (token[0]) {
    case "'":
      return token.slice(1, -1);
    case "M": {
      const month = date.getMonth();
      if (n >= 4) return MONTHS[month]!;
      if (n === 3) return MONTHS[month]!.slice(0, ABBREVIATED);
      return n === 2 ? pad2(month + 1) : String(month + 1);
    }
    case "d": {
      if (n >= 4) return WEEKDAYS[date.getDay()]!;
      if (n === 3) return WEEKDAYS[date.getDay()]!.slice(0, ABBREVIATED);
      return n === 2 ? pad2(date.getDate()) : String(date.getDate());
    }
    case "y":
      return n >= 3 ? String(date.getFullYear()) : pad2(date.getFullYear() % 100);
    case "h":
      return n >= 2 ? pad2(hours12) : String(hours12);
    case "H":
      return n >= 2 ? pad2(hours) : String(hours);
    case "m":
      return n >= 2 ? pad2(date.getMinutes()) : String(date.getMinutes());
    case "s":
      return n >= 2 ? pad2(date.getSeconds()) : String(date.getSeconds());
    default:
      return token.includes("/") && token.length > 1 ? meridiem(token, hours) : token;
  }
}

/** 按 Word 日期时间图样排出 date。 */
export function formatDocxDatePicture(date: Date, picture: string): string {
  return (picture.match(TOKEN_RE) ?? []).map((token) => tokenText(token, date)).join("");
}
