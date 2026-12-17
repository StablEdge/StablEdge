// docx 对外入口：worker.mjs、probes、测试都从这里取；实现按职责分在 docx-*.mjs。
//   docx-inspect.mjs   版式模型（页面/段落/表格/图片/字体度量）
//   docx-write.mjs     ChangeSet 写入与空白文档
export { inspectDocx } from "./docx-inspect.mjs";
export { applyDocxChangeSet, createBlankDocx } from "./docx-write.mjs";
//   docx-protection.mjs 编辑保护：写入兜底与「去掉保护的副本」
export { unprotectedDocxCopy } from "./docx-protection.mjs";
