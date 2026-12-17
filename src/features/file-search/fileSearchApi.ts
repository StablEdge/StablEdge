import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import {
  FILE_SEARCH_CONTEXT_LINES,
  FILE_SEARCH_RESULT_LIMIT,
  type FileSearchMode,
} from "./constants";
import {
  parseGlobList,
  type FileSearchFileGroup,
  type ReplacePreviewFile,
} from "./fileSearchStore";

export interface SearchOptions {
  searchId: string;
  query: string;
  mode: FileSearchMode;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  include: string;
  exclude: string;
  workspaceUuid: string | null;
}

export interface SearchResponse {
  searchId: string;
  status: string;
  degraded: boolean;
  files: FileSearchFileGroup[];
  matchCount: number;
}

export async function startWorkspaceSearch(options: SearchOptions): Promise<SearchResponse> {
  return invokeCmd(CMD.WORKSPACE_SEARCH_START, {
    request: {
      searchId: options.searchId,
      mode: options.mode,
      query: options.query,
      caseSensitive: options.caseSensitive,
      wholeWord: options.wholeWord,
      regex: options.regex,
      include: parseGlobList(options.include),
      exclude: parseGlobList(options.exclude),
      context: FILE_SEARCH_CONTEXT_LINES,
      limit: FILE_SEARCH_RESULT_LIMIT,
      workspaceUuid: options.workspaceUuid,
    },
  });
}

export interface ReplacePreviewResponse {
  token: string;
  expiresAtMs: number;
  files: Array<{
    path: string;
    matchCount: number;
    contentHash: string;
    mtimeMs: number;
    previewDiffLines: string[];
  }>;
}

export async function previewWorkspaceReplace(args: {
  searchId: string;
  query: string;
  replacement: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  include: string;
  exclude: string;
  workspaceUuid: string | null;
  selectedPaths?: string[];
}): Promise<ReplacePreviewResponse> {
  return invokeCmd(CMD.WORKSPACE_REPLACE_PREVIEW, {
    request: {
      searchId: args.searchId,
      query: args.query,
      replacement: args.replacement,
      caseSensitive: args.caseSensitive,
      wholeWord: args.wholeWord,
      regex: args.regex,
      include: parseGlobList(args.include),
      exclude: parseGlobList(args.exclude),
      workspaceUuid: args.workspaceUuid,
      selectedPaths: args.selectedPaths,
    },
  });
}

export async function applyWorkspaceReplace(args: {
  token: string;
  selectedPaths: string[];
}): Promise<{
  results: Array<{ path: string; status: string; message: string | null }>;
  okCount: number;
  conflictCount: number;
  errorCount: number;
}> {
  return invokeCmd(CMD.WORKSPACE_REPLACE_APPLY, {
    request: {
      token: args.token,
      selectedPaths: args.selectedPaths,
    },
  });
}

export function toReplacePreviewFiles(
  files: ReplacePreviewResponse["files"],
): ReplacePreviewFile[] {
  return files.map((file) => ({
    path: file.path,
    matchCount: file.matchCount,
    contentHash: file.contentHash,
    mtimeMs: file.mtimeMs,
    previewDiffLines: file.previewDiffLines,
    selected: true,
  }));
}
