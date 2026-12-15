import { create } from 'zustand'

interface EditorSettingsState {
  spellCheckEnabled: boolean
  loaded: boolean
  loading: boolean
  loadSpellCheck: () => Promise<void>
  setSpellCheckEnabled: (enabled: boolean) => Promise<void>
}

export const useEditorSettingsStore = create<EditorSettingsState>((set, get) => ({
  spellCheckEnabled: false,
  loaded: false,
  loading: false,

  loadSpellCheck: async () => {
    if (get().loaded || get().loading) return
    set({ loading: true })
    try {
      const enabled = await window.api.getSpellCheckEnabled()
      set({ spellCheckEnabled: Boolean(enabled), loaded: true })
    } catch {
      set({ loaded: true })
    } finally {
      set({ loading: false })
    }
  },

  setSpellCheckEnabled: async (enabled: boolean) => {
    set({ spellCheckEnabled: enabled })
    try {
      const persisted = await window.api.setSpellCheckEnabled(enabled)
      set({ spellCheckEnabled: Boolean(persisted), loaded: true })
    } catch {
      // Keep optimistic state if IPC fails
    }
  },
}))
