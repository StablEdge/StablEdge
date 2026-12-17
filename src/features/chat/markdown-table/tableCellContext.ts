import { createContext } from "react";

/**
 * 是否渲染在 Markdown 表格单元格里。单元格里的图片加载失败或地址不允许时，用紧凑占位
 * （虚线框 + 替代文字）代替正文里的整行文字，免得把表格撑宽。
 */
export const TableCellContext = createContext(false);
