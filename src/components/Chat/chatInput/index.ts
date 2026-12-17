export {
  serializeEditable,
  placeCursorAfter,
  extractMentionNamesFromEditable,
  extractMentionTargetsFromEditable,
  extractSkillNamesFromEditable,
  extractCodeReferences,
  extractOfficeReferences,
  extractContextReferences,
  SKILL_ATTR,
  MENTION_ATTR,
  MENTION_UUID_ATTR,
  FILE_ATTR,
  FILE_DIRECTORY_ATTR,
  CODE_REF_ATTR,
  CODE_REF_DATA_ATTR,
  OFFICE_REF_ATTR,
  OFFICE_REF_DATA_ATTR,
  type MentionTarget,
} from "./serializeEditable";
export {
  createSkillChip,
  createMentionChip,
  createFileChip,
  updateImageFileChip,
  createCodeReferenceChip,
  createOfficeReferenceChip,
  CODE_REF_CLOSE_ATTR,
  FILE_CLOSE_ATTR,
  OFFICE_REF_CLOSE_ATTR,
  mergeAttachedFiles,
  type AttachedFile,
} from "./chipFactory";
export { insertChipAtCaret, rangeFromPoint, trackEditableCaret } from "./caretInsert";
export { SKILL_TOKEN_PREFIX, SKILL_TRIGGER_CHAR, SKILL_TRIGGER_RE } from "./skillToken";
export {
  hydrateEditable,
  chipHintsFromMetadata,
  chipHintsFromUnknown,
  chipHintsFromEditable,
  compactChipHints,
  META_EXPLICIT_SKILLS,
  META_MENTION_USERS,
  type ChipHints,
  type FillInputHandler,
} from "./hydrateEditable";
export {
  CHIP_BASE_CLASS,
  CHIP_LABEL_CLASS,
  CHIP_LABEL_MAX_WIDTH_CLASS,
  CHIP_MENTION_CLASS,
  CHIP_META_CLASS,
  CHIP_SKILL_CLASS,
  CHIP_THUMB_CLASS,
  COMPOSER_EDITABLE_CLASS,
  COMPOSER_INPUT_MIN_HEIGHT_CLASS,
  COMPOSER_LINE_HEIGHT,
  COMPOSER_MIN_LINES,
} from "./chatInputClasses";
export {
  FILE_MARKER_DIRECTORY_KIND,
  parseFileMarker,
  serializeFileMarker,
  type ParsedFileMarker,
} from "./fileMarker";
export {
  CODE_REF_MIME,
  parseCodeRef,
  resolveAbsolutePath,
  formatLineRange,
  parseCodeRefMarker,
  absolutePathFromMarker,
  serializeCodeRefMarker,
  buildCodeReference,
  serializeCodeRef,
  resolveReferencePath,
  type ParsedCodeRefMarker,
} from "./codeReference";
export {
  OFFICE_REF_MIME,
  parseOfficeRef,
  parseOfficeRefMarker,
  serializeOfficeRef,
  serializeOfficeRefMarker,
  buildOfficeReference,
  formatOfficeLocator,
} from "./officeReference";
export {
  CONTEXT_REF_ATTR,
  CONTEXT_REF_DATA_ATTR,
  CONTEXT_REF_CLOSE_ATTR,
  CONTEXT_REF_MARKER_RE,
  buildContextReference,
  parseContextRef,
  parseContextRefMarker,
  serializeContextRef,
  serializeContextRefMarker,
} from "./contextReference";
export {
  createContextReferenceChip,
  contextRefChipStyle,
  contextRefTooltip,
  CONTEXT_REF_ICON_SVG_HTML,
} from "./contextReferenceChip";
