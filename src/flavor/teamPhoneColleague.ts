/**
 * 团队版专有模块表·手机替同事执行：StablEdge Me 的实现（整块剥掉）。
 * 不登记、不订阅同事卡，任何 need 都不是同事卡，手机上只剩密钥卡。
 */
import type { TeamPhoneColleague } from "./teamTables.types";

const noop = () => {};

// 标注成接口类型而不是 satisfies：空实现不声明参数，调用方仍按接口传参。
export const TEAM_PHONE_COLLEAGUE: TeamPhoneColleague = {
  syncColleagueForms: noop,
  listenColleagueConfirmed: null,
  isColleagueCard: () => false,
  resetColleagueFormsForTest: noop,
};
