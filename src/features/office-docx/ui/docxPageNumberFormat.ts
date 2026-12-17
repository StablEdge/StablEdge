/**
 * 页码的显示格式（WPS 实测 hf_fmt：15 种格式各量到 347 页，另量了 0、1000、1001、2024 等边界）。
 * 格式名是 w:pgNumType/@w:fmt 的取值；域开关（\* ROMAN 等）由 worker 换成同一套名字，另有 hex。
 * 没量过的格式（cardinalText、hebrew1 …）和量程外的数按十进制，不猜。
 */
const ROMAN: readonly (readonly [number, string])[] = [
  [1000, "M"],
  [900, "CM"],
  [500, "D"],
  [400, "CD"],
  [100, "C"],
  [90, "XC"],
  [50, "L"],
  [40, "XL"],
  [10, "X"],
  [9, "IX"],
  [5, "V"],
  [4, "IV"],
  [1, "I"],
];
const ROMAN_MAX = 1000;
const LETTERS = 26;
const CIRCLED_MAX = 20;
const CIRCLED_ONE = 0x2460;
const FULL_WIDTH_ZERO = 0xff10;
const CHINESE_MAX = 9999;

interface ChineseDigits {
  digits: string;
  units: readonly string[];
  /** 10–19 写成「十、十一」而不是「一十、一十一」。 */
  shortTen: boolean;
}

const CHINESE_COUNTING: ChineseDigits = {
  digits: "〇一二三四五六七八九",
  units: ["", "十", "百", "千"],
  shortTen: true,
};
const CHINESE_LEGAL: ChineseDigits = {
  digits: "零壹贰叁肆伍陆柒捌玖",
  units: ["", "拾", "佰", "仟"],
  shortTen: false,
};

/** 1–1000 的罗马数字；0 是空串；更大的 WPS 退回十进制（返回 null）。 */
function roman(value: number): string | null {
  if (value === 0) return "";
  if (value > ROMAN_MAX) return null;
  let rest = value;
  let out = "";
  for (const [step, glyph] of ROMAN) {
    while (rest >= step) {
      out += glyph;
      rest -= step;
    }
  }
  return out;
}

/** 双射 26 进制：26 = Z、27 = AA、703 = AAA（不是 Word 的 AA、BB、CC）；0 显示 A。 */
function letters(value: number): string {
  let rest = Math.max(value, 1);
  let out = "";
  while (rest > 0) {
    const digit = (rest - 1) % LETTERS;
    out = String.fromCharCode(65 + digit) + out;
    rest = (rest - 1 - digit) / LETTERS;
  }
  return out;
}

/** 一百一十、七百〇二、二千〇二十四；中间连续的零只写一个，末尾的零不写。 */
function chinese(value: number, set: ChineseDigits): string | null {
  if (value > CHINESE_MAX) return null;
  const zero = set.digits.charAt(0);
  if (value === 0) return zero;
  const digits = String(value).split("").map(Number);
  let out = "";
  let pendingZero = false;
  digits.forEach((digit, index) => {
    if (digit === 0) {
      pendingZero = out !== "";
      return;
    }
    if (pendingZero) out += zero;
    pendingZero = false;
    const unit = set.units[digits.length - 1 - index]!;
    const leadingTen = set.shortTen && digit === 1 && unit === set.units[1] && out === "";
    out += (leadingTen ? "" : set.digits.charAt(digit)) + unit;
  });
  return out;
}

const ORDINAL_SUFFIXES = ["th", "st", "nd", "rd"];

/** 1st、2nd、3rd、4th；11–13、111–113 是 th。 */
function ordinal(value: number): string {
  const lastTwo = value % 100;
  const teen = lastTwo >= 11 && lastTwo <= 13;
  const suffix = teen ? "th" : (ORDINAL_SUFFIXES[value % 10] ?? "th");
  return `${value}${suffix}`;
}

function formatted(value: number, format: string): string | null {
  switch (format) {
    case "upperRoman":
      return roman(value);
    case "lowerRoman":
      return roman(value)?.toLowerCase() ?? null;
    case "upperLetter":
      return letters(value);
    case "lowerLetter":
      return letters(value).toLowerCase();
    // ECMA-376 示例与 WPS 实测（w_ed03018c 页脚）都是「- 1 -」：连字符与数字之间各一个空格。
    case "numberInDash":
      return `- ${value} -`;
    case "chineseCounting":
    case "chineseCountingThousand":
    case "ideographDigital":
      return chinese(value, CHINESE_COUNTING);
    case "chineseLegalSimplified":
      return chinese(value, CHINESE_LEGAL);
    case "decimalFullWidth":
      return String(value).replace(/\d/g, (d) => String.fromCharCode(FULL_WIDTH_ZERO + Number(d)));
    case "decimalEnclosedCircle":
      return value >= 1 && value <= CIRCLED_MAX
        ? String.fromCharCode(CIRCLED_ONE + value - 1)
        : null;
    case "decimalZero":
      return String(value).padStart(2, "0");
    case "ordinal":
      return ordinal(value);
    case "hex":
      return value.toString(16).toUpperCase();
    default:
      return null;
  }
}

/** 页码 value 按 format 显示成什么；format 缺省、不认识或数不在该格式的量程里时是十进制。 */
export function formatPageNumber(value: number, format: string | null | undefined): string {
  const whole = Math.trunc(value);
  if (!format || whole < 0) return String(whole);
  return formatted(whole, format) ?? String(whole);
}
