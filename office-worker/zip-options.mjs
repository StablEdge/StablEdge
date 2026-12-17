/**
 * Office 包（docx / pptx / xlsx）重新打包时的统一 JSZip 选项。
 *
 * - 存盘按 DEFLATE 压缩：JSZip 默认 STORE，不压缩时存一次体积会涨几倍；Office 自己存出来的包也是 DEFLATE。
 * - 写部件不补目录项：JSZip 默认给每个父目录补一条空目录项（如 `word/`），Office 存的包里没有这类项。
 */
export const ZIP_GENERATE_OPTIONS = Object.freeze({ type: "nodebuffer", compression: "DEFLATE" });

export const ZIP_PART_OPTIONS = Object.freeze({ createFolders: false });
