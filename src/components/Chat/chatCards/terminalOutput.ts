import { parseShellEndLine, type ShellEnd } from "../../../features/chat/tool-output/shellOutcome";

type OutputSection = { kind: "stdout" | "stderr" | "text"; text: string };

export interface ParsedTerminalOutput {
  sections: OutputSection[];
  exitCode: number | null;
  truncated: boolean;
  shellId: string;
  /** `[shell_end …]` 行；老会话没有它时为 null，卡片走旧逻辑。 */
  shellEnd: ShellEnd | null;
}

const SECTION_MARKERS: Record<string, OutputSection["kind"]> = {
  "[stdout]": "stdout",
  "[stderr]": "stderr",
  "[recent_output]": "stdout",
  "[output]": "stdout",
  "[output_delta]": "stdout",
};

/**
 * 解析 `shell_tool._format_*` 产出的文本：`[stdout]` / `[stderr]` 分段、
 * `[exit_code: N]`、`[output was truncated]`、`[persistent terminal created] shell_id=…`、
 * `[shell_end …]`。
 * 标记行本身不展示，只转成结构化字段。
 */
export function parseTerminalOutput(output: string): ParsedTerminalOutput {
  const sections: OutputSection[] = [];
  let exitCode: number | null = null;
  let truncated = false;
  let shellId = "";
  let shellEnd: ShellEnd | null = null;
  let current: OutputSection | null = null;
  const push = (kind: OutputSection["kind"]) => {
    current = { kind, text: "" };
    sections.push(current);
  };
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    const marker = SECTION_MARKERS[trimmed];
    if (marker) {
      push(marker);
      continue;
    }
    const exit = trimmed.match(/^\[(?:no output, )?exit_code:\s*(-?\d+)\]$/);
    if (exit) {
      exitCode = Number(exit[1]);
      continue;
    }
    const end = parseShellEndLine(trimmed);
    if (end) {
      shellEnd = end;
      continue;
    }
    if (trimmed === "[output was truncated]") {
      truncated = true;
      continue;
    }
    const created = trimmed.match(/^\[persistent terminal created\]\s*shell_id=(\S+)/);
    if (created) {
      shellId = created[1];
      continue;
    }
    if (!current) push(output.startsWith("Error") ? "stderr" : "text");
    const section = current as unknown as OutputSection;
    section.text = section.text ? `${section.text}\n${line}` : line;
  }
  return {
    sections: sections.filter((s) => s.text.trim()),
    exitCode,
    truncated,
    shellId,
    shellEnd,
  };
}

export type ShellTokenKind =
  | "cmd"
  | "string"
  | "flag"
  | "number"
  | "variable"
  | "operator"
  | "text";

const TOKEN_RE =
  /(\s+)|(@'[\s\S]*?'@|@"[\s\S]*?"@|'(?:[^']|'')*'?|"(?:[^"\\`]|[\\`].)*"?)|(\|\||&&|[|;&<>]+)|(\$[\w:]+|\$\{[^}]*\}|%\w+%)|(--?[A-Za-z][\w-]*)|(\d+(?:\.\d+)?\b)|([^\s|;&<>'"]+)/y;

/** 把 shell / PowerShell 命令切成高亮 token；管道、`;`、`&&`、换行之后的首个词视为命令名。 */
export function tokenizeShellCommand(command: string): { kind: ShellTokenKind; text: string }[] {
  const tokens: { kind: ShellTokenKind; text: string }[] = [];
  let expectCommand = true;
  let pos = 0;
  while (pos < command.length) {
    TOKEN_RE.lastIndex = pos;
    const m = TOKEN_RE.exec(command);
    if (!m) {
      tokens.push({ kind: "text", text: command.slice(pos) });
      break;
    }
    pos = TOKEN_RE.lastIndex;
    const [text, space, str, op, variable, flag, num] = m;
    if (space !== undefined) {
      if (space.includes("\n")) expectCommand = true;
      tokens.push({ kind: "text", text });
    } else if (str !== undefined) {
      tokens.push({ kind: "string", text });
      expectCommand = false;
    } else if (op !== undefined) {
      tokens.push({ kind: "operator", text });
      expectCommand = !/^[<>]+$/.test(op);
    } else if (variable !== undefined) {
      tokens.push({ kind: "variable", text });
      expectCommand = false;
    } else if (flag !== undefined && !expectCommand) {
      tokens.push({ kind: "flag", text });
    } else if (num !== undefined && !expectCommand) {
      tokens.push({ kind: "number", text });
    } else {
      tokens.push({ kind: expectCommand ? "cmd" : "text", text });
      expectCommand = false;
    }
  }
  return tokens;
}
