export { OfficeFindBar } from "./OfficeFindBar";
export type { OfficeFindBarProps, OfficeFindCounter } from "./OfficeFindBar";
export { OfficeFindButton, OfficeFindDivider, OfficeFindToggle } from "./OfficeFindBarParts";
export type { OfficeFindReplaceProps } from "./OfficeFindReplaceRow";
export {
  OFFICE_FIND_BAR_ATTR,
  OFFICE_FIND_HIGHLIGHT_OWNER_PREFIX,
  OFFICE_FIND_MATCH_CAP,
  OFFICE_FIND_RECOUNT_DEBOUNCE_MS,
  OFFICE_FIND_REPLACE_ATTR,
} from "./constants";
export {
  capCount,
  findMatchOffsets,
  findOffsetsInPrepared,
  isWordChar,
  normalizeQuery,
  prepareHaystack,
} from "./officeFindMatch";
export type { OfficeFindCount, OfficeFindOptions } from "./officeFindMatch";
export {
  isOfficeFindOpenShortcut,
  isOfficeFindStepShortcut,
  isOfficeReplaceShortcut,
  ownsOfficeReplaceShortcut,
  selectionPrefill,
  useOfficeFindHotkeys,
} from "./useOfficeFindHotkeys";
export type { OfficeFindHotkeyHandlers } from "./useOfficeFindHotkeys";
