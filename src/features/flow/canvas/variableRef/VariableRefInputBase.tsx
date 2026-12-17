import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Edge, Node } from "@xyflow/react";
import type { DataType, WorkflowNodeData } from "../../../../types/workflow";
import {
  collectUpstreamVariables,
  type EffectiveOutputsResolver,
  type VariableRefOption,
} from "./collectUpstream";
import { VariableRefPopupBase } from "./VariableRefPopupBase";

const VARIABLE_SEGMENT_RE = /(\{\{[^}]+\}\})/g;
const SINGLE_VARIABLE_RE = /^\{\{[^}]+\}\}$/;

export interface VariableRefInputBaseProps {
  value: string;
  onChange: (value: string) => void;
  nodes: Node<WorkflowNodeData>[];
  edges: Edge[];
  selectedNodeId: string | null;
  getEffectiveOutputs: EffectiveOutputsResolver;
  multiline?: boolean;
  placeholder?: string;
  className?: string;
  rows?: number;
  allowedDataTypes?: DataType[];
}

function serializeEditable(element: HTMLElement): string {
  let result = "";
  for (const child of Array.from(element.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      result += child.textContent ?? "";
    } else if (child instanceof HTMLElement && child.dataset.ref) {
      result += child.dataset.ref;
    } else if (child instanceof HTMLElement) {
      result += child.textContent ?? "";
    }
  }
  return result;
}

function textBeforeCursor(): string {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return "";
  const range = selection.getRangeAt(0);
  if (!(range.startContainer instanceof Text)) return "";
  return range.startContainer.textContent?.slice(0, range.startOffset) ?? "";
}

function filterAfterSlash(): string {
  const text = textBeforeCursor();
  const index = text.lastIndexOf("/");
  return index === -1 ? "" : text.slice(index + 1);
}

export function VariableRefInputBase({
  value,
  onChange,
  nodes,
  edges,
  selectedNodeId,
  getEffectiveOutputs,
  multiline = false,
  placeholder,
  className = "",
  rows = 4,
  allowedDataTypes,
}: VariableRefInputBaseProps) {
  const { t } = useTranslation("tasks");
  const editorRef = useRef<HTMLDivElement>(null);
  const [popupOpen, setPopupOpen] = useState(false);
  const [popupRect, setPopupRect] = useState({ top: 0, left: 0 });
  const [popupFilter, setPopupFilter] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const filteredOptionsRef = useRef<VariableRefOption[]>([]);
  const selectRef = useRef<(option: VariableRefOption) => void>(() => {});
  const lastSerializedRef = useRef(value);
  const lastNodeIdRef = useRef<string | null>(selectedNodeId);

  const options = useMemo(
    () =>
      selectedNodeId
        ? collectUpstreamVariables(selectedNodeId, nodes, edges, getEffectiveOutputs)
        : [],
    [edges, getEffectiveOutputs, nodes, selectedNodeId],
  );

  const labelMap = useMemo(() => {
    const map = new Map<string, { nodeLabel: string; ports: Map<string, string> }>();
    for (const node of nodes) {
      const ports = new Map<string, string>();
      for (const port of getEffectiveOutputs(node.data.nodeType, node.data.config)) {
        ports.set(port.id, port.label);
      }
      map.set(node.id, { nodeLabel: node.data.label, ports });
    }
    return map;
  }, [getEffectiveOutputs, nodes]);

  /**
   * 引用的节点不在当前作用域时标成失效：删掉上游节点后引用会静默留下来，
   * 以前这里只是原样显示 `{{id.port}}`，看不出它已经取不到值了。
   */
  const describeRef = useCallback(
    (ref: string): { label: string; missing: boolean } => {
      const inner = ref.slice(2, -2);
      const dot = inner.indexOf(".");
      if (dot === -1) return { label: ref, missing: false };
      const nodeId = inner.slice(0, dot);
      const portId = inner.slice(dot + 1);
      const entry = labelMap.get(nodeId);
      return entry
        ? { label: `${entry.nodeLabel} / ${entry.ports.get(portId) ?? portId}`, missing: false }
        : { label: ref, missing: true };
    },
    [labelMap],
  );

  const emitInput = useCallback(() => {
    const element = editorRef.current;
    if (!element) return;
    const raw = serializeEditable(element);
    lastSerializedRef.current = raw;
    onChange(raw);
    if (popupOpen) {
      setPopupFilter(filterAfterSlash());
      setActiveIndex(0);
    }
  }, [onChange, popupOpen]);

  const createChip = useCallback(
    (ref: string, label: string, missing = false) => {
      const chip = document.createElement("span");
      chip.contentEditable = "false";
      chip.dataset.ref = ref;
      if (missing) chip.dataset.refMissing = "true";
      chip.className =
        "inline-flex items-center gap-0.5 px-1.5 py-0.5 mx-0.5 rounded " +
        (missing
          ? "bg-red-100 dark:bg-red-900/40 text-danger line-through decoration-1 "
          : "bg-blue-100 dark:bg-blue-900/40 text-info ") +
        "text-caption font-medium select-none align-baseline whitespace-nowrap cursor-default";
      chip.textContent = label;
      chip.title = missing ? t("variableRef.missing", { ref }) : ref;

      const remove = document.createElement("span");
      remove.className =
        "ml-0.5 cursor-pointer opacity-50 hover:opacity-100 text-micro leading-none";
      remove.textContent = "×";
      remove.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        event.stopPropagation();
        chip.remove();
        emitInput();
      });
      chip.appendChild(remove);
      return chip;
    },
    [emitInput, t],
  );

  const buildDom = useCallback(
    (container: HTMLDivElement, raw: string) => {
      container.innerHTML = "";
      for (const part of raw.split(VARIABLE_SEGMENT_RE).filter(Boolean)) {
        if (!SINGLE_VARIABLE_RE.test(part)) {
          container.appendChild(document.createTextNode(part));
          continue;
        }
        const { label, missing } = describeRef(part);
        container.appendChild(createChip(part, label, missing));
      }
    },
    [createChip, describeRef],
  );

  useLayoutEffect(() => {
    const element = editorRef.current;
    if (!element) return;
    if (
      value === lastSerializedRef.current &&
      element.childNodes.length > 0 &&
      lastNodeIdRef.current === selectedNodeId
    ) {
      return;
    }
    buildDom(element, value);
    lastSerializedRef.current = value;
    lastNodeIdRef.current = selectedNodeId;
  }, [buildDom, selectedNodeId, value]);

  const closePopup = useCallback(() => {
    setPopupOpen(false);
    setPopupFilter("");
    setActiveIndex(0);
  }, []);

  const openPopup = useCallback(() => {
    const element = editorRef.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    setPopupRect({
      top: rect.bottom + 4,
      left: rect.left,
    });
    setPopupFilter("");
    setActiveIndex(0);
    setPopupOpen(true);
  }, []);

  const removeSlashQuery = useCallback(() => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (!(range.startContainer instanceof Text)) return;
    const text = range.startContainer;
    const content = text.textContent ?? "";
    const slashIndex = content.lastIndexOf("/", range.startOffset - 1);
    if (slashIndex === -1) return;
    text.textContent = content.slice(0, slashIndex) + content.slice(range.startOffset);
    range.setStart(text, slashIndex);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  }, []);

  const selectOption = useCallback(
    (option: VariableRefOption) => {
      const element = editorRef.current;
      if (!element) return;
      element.focus();
      removeSlashQuery();

      const selection = window.getSelection();
      const range =
        selection && selection.rangeCount > 0
          ? selection.getRangeAt(0)
          : (() => {
              const fallback = document.createRange();
              fallback.selectNodeContents(element);
              fallback.collapse(false);
              return fallback;
            })();
      const chip = createChip(option.ref, `${option.nodeLabel} / ${option.portLabel}`);
      range.deleteContents();
      range.insertNode(chip);
      range.setStartAfter(chip);
      range.collapse(true);
      selection?.removeAllRanges();
      selection?.addRange(range);
      emitInput();
      closePopup();
    },
    [closePopup, createChip, emitInput, removeSlashQuery],
  );
  selectRef.current = selectOption;

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key === "/" && !popupOpen) {
        setTimeout(openPopup, 0);
        return;
      }
      if (popupOpen) {
        if (event.key === "Escape" || event.key === " ") {
          if (event.key === "Escape") event.preventDefault();
          closePopup();
          return;
        }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const direction = event.key === "ArrowDown" ? 1 : -1;
          setActiveIndex((index) =>
            Math.max(0, Math.min(index + direction, filteredOptionsRef.current.length - 1)),
          );
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          const option = filteredOptionsRef.current[activeIndex];
          if (option) selectRef.current(option);
          return;
        }
      }
      if (!multiline && event.key === "Enter") event.preventDefault();
    },
    [activeIndex, closePopup, multiline, openPopup, popupOpen],
  );

  const minHeight = multiline ? `${Math.max(rows * 1.6, 3)}em` : "2.2em";
  return (
    <>
      <div
        ref={editorRef}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline={multiline}
        className={`w-full overflow-y-auto whitespace-pre-wrap break-words leading-relaxed ${className}`}
        style={{ minHeight, maxHeight: multiline ? "16em" : "2.2em" }}
        onInput={emitInput}
        onKeyDown={handleKeyDown}
        onPaste={(event) => {
          event.preventDefault();
          document.execCommand("insertText", false, event.clipboardData.getData("text/plain"));
        }}
        onBlur={() => {
          setTimeout(() => {
            if (popupOpen && !document.activeElement?.closest("[data-var-popup]")) closePopup();
          }, 150);
        }}
        data-placeholder={placeholder}
      />
      {popupOpen && (
        <VariableRefPopupBase
          anchorRect={popupRect}
          options={options}
          filter={popupFilter}
          activeIdx={activeIndex}
          allowedDataTypes={allowedDataTypes}
          onSelect={selectOption}
          onClose={closePopup}
          onFilteredRef={(filtered) => {
            filteredOptionsRef.current = filtered;
          }}
        />
      )}
    </>
  );
}
