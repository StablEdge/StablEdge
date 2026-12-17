import { create } from "zustand";

interface ConversationSearchStore {
  isOpen: boolean;
  open: () => void;
  close: () => void;
}

export const useConversationSearchStore = create<ConversationSearchStore>((set) => ({
  isOpen: false,
  open: () => set({ isOpen: true }),
  close: () => set({ isOpen: false }),
}));

export function openConversationSearchModal(): void {
  useConversationSearchStore.getState().open();
}
