import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Rule, RuleCategory, RuleMistakeEvent } from '../types/rules'
import {
  resolveCategoryDelete,
  wouldCreateCategoryCycle,
  type RuleCategoryDeleteMode,
} from '../engine/rulesTree'

interface RulesStore {
  categories: RuleCategory[]
  rules: Rule[]
  addCategory: (category: RuleCategory) => void
  updateCategory: (id: string, updates: Partial<Omit<RuleCategory, 'id'>>) => void
  deleteCategory: (id: string, mode?: RuleCategoryDeleteMode) => void
  addRule: (rule: Rule) => void
  updateRule: (id: string, updates: Partial<Omit<Rule, 'id'>>) => void
  deleteRule: (id: string) => void
  toggleInternalized: (id: string, value?: boolean) => void
  moveRule: (id: string, categoryId: string | null) => void
  logMistakeEvent: (id: string, event?: { date?: string; note?: string }) => void
  removeMistakeEvent: (id: string, eventId: string) => void
  setMistakeCount: (id: string, count: number) => void
}

export const useRulesStore = create<RulesStore>()(
  persist(
    (set) => ({
      categories: [],
      rules: [],

      addCategory: (category) =>
        set((state) => ({ categories: [...state.categories, category] })),

      updateCategory: (id, updates) =>
        set((state) => {
          if (
            updates.parentId !== undefined &&
            wouldCreateCategoryCycle(state.categories, id, updates.parentId)
          ) {
            return state
          }
          return {
            categories: state.categories.map((c) =>
              c.id === id ? { ...c, ...updates } : c
            ),
          }
        }),

      deleteCategory: (id, mode = 'promote') =>
        set((state) => {
          const next = resolveCategoryDelete(state.categories, state.rules, id, mode)
          return {
            categories: next.categories,
            rules: next.rules,
          }
        }),

      addRule: (rule) =>
        set((state) => ({ rules: [...state.rules, rule] })),

      updateRule: (id, updates) =>
        set((state) => ({
          rules: state.rules.map((r) => {
            if (r.id !== id) return r
            const next: Rule = {
              ...r,
              ...updates,
              updatedAt: updates.updatedAt ?? new Date().toISOString(),
            }
            if (updates.internalized !== undefined && updates.internalized !== r.internalized) {
              if (updates.internalized) {
                next.internalizedAt = updates.internalizedAt ?? new Date().toISOString()
              } else {
                delete next.internalizedAt
              }
            }
            return next
          }),
        })),

      deleteRule: (id) =>
        set((state) => ({
          rules: state.rules.filter((r) => r.id !== id),
        })),

      toggleInternalized: (id, value) =>
        set((state) => ({
          rules: state.rules.map((r) => {
            if (r.id !== id) return r
            const nextVal = value !== undefined ? value : !r.internalized
            const now = new Date().toISOString()
            const next: Rule = {
              ...r,
              internalized: nextVal,
              updatedAt: now,
            }
            if (nextVal) next.internalizedAt = now
            else delete next.internalizedAt
            return next
          }),
        })),

      moveRule: (id, categoryId) =>
        set((state) => ({
          rules: state.rules.map((r) =>
            r.id === id
              ? { ...r, categoryId, updatedAt: new Date().toISOString() }
              : r
          ),
        })),

      logMistakeEvent: (id, event) =>
        set((state) => ({
          rules: state.rules.map((r) => {
            if (r.id !== id) return r
            const now = new Date().toISOString()
            const date = event?.date?.trim() || now.slice(0, 10)
            const note = event?.note?.trim()
            const entry: RuleMistakeEvent = {
              id: crypto.randomUUID(),
              date,
              ...(note ? { note } : {}),
            }
            const prevEvents = r.mistakeEvents ?? []
            const prevCount = r.mistakeCount ?? prevEvents.length
            return {
              ...r,
              mistakeEvents: [entry, ...prevEvents],
              mistakeCount: prevCount + 1,
              updatedAt: now,
            }
          }),
        })),

      removeMistakeEvent: (id, eventId) =>
        set((state) => ({
          rules: state.rules.map((r) => {
            if (r.id !== id) return r
            const prevEvents = r.mistakeEvents ?? []
            const nextEvents = prevEvents.filter((e) => e.id !== eventId)
            if (nextEvents.length === prevEvents.length) return r
            const prevCount = r.mistakeCount ?? prevEvents.length
            return {
              ...r,
              mistakeEvents: nextEvents,
              mistakeCount: Math.max(0, prevCount - 1),
              updatedAt: new Date().toISOString(),
            }
          }),
        })),

      setMistakeCount: (id, count) =>
        set((state) => ({
          rules: state.rules.map((r) =>
            r.id === id
              ? {
                  ...r,
                  mistakeCount: Math.max(0, Math.round(count)),
                  updatedAt: new Date().toISOString(),
                }
              : r
          ),
        })),
    }),
    { name: 'to-live-rules', version: 1 }
  )
)
