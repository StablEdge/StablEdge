/**
 * Person 域 entities barrel：人名显示与搜索规则。
 */
export {
  fromWireNames,
  namesMatch,
  normalizeNameKeyword,
  personDisplayName,
  personSearchNames,
} from "./displayName";
export type { PersonNames, WirePersonNames } from "./displayName";
