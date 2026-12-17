/**
 * 团队版专有模块表·同事分享的协议、收件箱与同事条：StablEdge Me 的空实现（Me 没有同事，收不到也发不出分享）。
 * me 档构建时 vite.config.ts 把 `flavor/teamShare` 指到这里，导出开源树时替换 `teamShare.ts`。
 */
import { PARTY_I18N_NS } from "../features/collab/party-picker/constants";
import type { TeamShare } from "./teamTables.types";

const noop = () => {};
const NO_NEUTRALIZED: ReadonlySet<string> = new Set();
const INBOX_FIRST_PAGE = 1;
const INBOX_PAGE_SIZE = 50;
/** 回复上限：Me 发不出回复，只给待办留言框一个有限的值。 */
const REPLY_MAX_CHARS = 4000;

// 标注成接口类型而不是 satisfies：空实现不声明参数，调用方仍按接口传参。
export const TEAM_SHARE: TeamShare = {
  // 语言包命名空间照旧（和 @ 选人菜单同一个）。
  i18nNs: PARTY_I18N_NS,
  // 分享链接前缀照旧：待办描述里认链接用，Me 里不会出现这种链接。
  deeplinkPrefix: "stabledge://share/",
  // 没有分享报错：码名全空，认码一律认不出。
  codeName: {
    PARTY_INACTIVE: "",
    RECIPIENT_UNAVAILABLE: "",
    NOT_FOUND: "",
    REVOKED: "",
    CONTENT_INVALID: "",
    TOO_LARGE: "",
    RATE_LIMITED: "",
  },
  normalizeCode: () => null,
  errorKindOf: () => "generic",
  errorKindGeneric: "generic",
  errorI18nKey: () => "",
  errorCodeOf: () => "",
  replyMaxChars: REPLY_MAX_CHARS,
  sendReply: () => Promise.resolve(),
  inboxFirstPage: INBOX_FIRST_PAGE,
  inboxPageSize: INBOX_PAGE_SIZE,
  listInbox: (page) => Promise.resolve({ items: [], page, page_size: INBOX_PAGE_SIZE, total: 0 }),
  isDevMockEnabled: () => false,
  readResolvedNotifications: noop,
  uuidFromNotification: () => null,
  isNotificationKind: () => false,
  subscribeHostChanges: () => noop,
  mentionColleagueOptions: () => ({}),
  stripEntryOf: () => null,
  useNeutralizedEntries: () => NO_NEUTRALIZED,
  resetEntriesForTest: noop,
};
