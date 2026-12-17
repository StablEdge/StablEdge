/**
 * 编辑器的分节布局：按分节切分块，各节量到的页数汇总成总页数写进 store（底部状态栏显示），
 * 再算出各节第一页的奇偶和页码。从 DocxEditorBody 原样搬出。
 */
import { useCallback, useEffect, useMemo, useState } from "react";

import { useDocxViewStore } from "../../../stores/docxViewStore";
import type { DocxModel } from "../model/docxModel";
import {
  docxSectionViews,
  sectionFirstPageOdd,
  sectionPageNumbering,
  sectionStartsOnOddPage,
} from "./docxHeaderFooter";

export function useDocxSectionLayout(path: string, model: DocxModel | null) {
  // 各节测量页数 → 汇总为总页数写入 store，供底部状态栏显示。
  const [sectionPageCounts, setSectionPageCounts] = useState<number[]>([]);
  const setPageCount = useDocxViewStore((s) => s.setPageCount);
  const onSectionPageCount = useCallback((index: number, count: number) => {
    setSectionPageCounts((prev) => {
      if (prev[index] === count) return prev;
      const next = prev.slice();
      next[index] = count;
      return next;
    });
  }, []);
  useEffect(() => {
    const total = sectionPageCounts.reduce((sum, n) => sum + (n || 0), 0);
    setPageCount(path, total);
  }, [sectionPageCounts, path, setPageCount]);
  useEffect(() => {
    // 切换文件时清空旧的分节页数，避免残留导致总数偏大。
    setSectionPageCounts([]);
  }, [path]);

  // 按分节切分块：每节用各自页面尺寸（含横页）与页眉页脚渲染。无 sections 时回退单一 page。
  const sectionViews = useMemo(() => (model ? docxSectionViews(model) : []), [model]);
  // 奇偶页不同的文档：各节第一页是奇数页还是偶数页，要看前面各节量到的页数。
  const firstPageOdd = useMemo(
    () => sectionFirstPageOdd(sectionViews, sectionPageCounts),
    [sectionViews, sectionPageCounts],
  );
  // 变更竖线画在外侧页边，所有文档都要知道各节从奇数页还是偶数页起（不引起重新分页）。
  const markupFirstPageOdd = useMemo(
    () => sectionStartsOnOddPage(sectionViews, sectionPageCounts),
    [sectionViews, sectionPageCounts],
  );
  // 页眉页脚里的页码：各节第一页的页码和全文页数（经 context 下传，只有页眉页脚层跟着变）。
  const pageNumbering = useMemo(
    () => sectionPageNumbering(sectionViews, sectionPageCounts),
    [sectionViews, sectionPageCounts],
  );

  return { sectionViews, firstPageOdd, markupFirstPageOdd, pageNumbering, onSectionPageCount };
}
