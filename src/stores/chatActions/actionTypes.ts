import type { ChatState } from "../chatState";

export type ChatSet = (
  partial: Partial<ChatState> | ((state: ChatState) => Partial<ChatState>),
) => void;

export type ChatGet = () => ChatState;
