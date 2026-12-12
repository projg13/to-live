import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type {
  Ingredient,
  PrePrepItem,
  Recipe,
  EatingSlot,
  DayMealSlot,
  DayMenuPlan,
  DayMenuTemplate,
  DaySlotDish,
  WeekMenuPlan,
  ShoppingListState,
  ShoppingListManualItem,
  MealCookedLog,
} from '../types/menu'
import { getSlotRecipeIds } from '../types/menu'
import {
  DEFAULT_EATING_SLOTS,
  MENU_DAY_NAMES,
  applyMarkMealCooked,
  applyShoppingRestock,
  applySlotMutation,
  createDefaultShoppingListState,
  createEmptyWeekPlan,
  normalizeMenuPersistedState,
} from '../engine/kitchenStateOps'

export { DEFAULT_EATING_SLOTS }

interface MenuStore {
  ingredients: Ingredient[]
  prePrepItems: PrePrepItem[]
  recipes: Recipe[]
  eatingSlots: EatingSlot[]
  dayMenuTemplates: DayMenuTemplate[]
  weekPlan: WeekMenuPlan
  dateOverrides: Record<string, DayMenuPlan>
  shoppingList: ShoppingListState
  cookedLogs: MealCookedLog[]

  // Day Menu Template Actions
  saveDayAsTemplate: (dayIndex: number, templateName: string) => void
  applyTemplateToDay: (dayIndex: number, templateId: string) => void
  deleteDayMenuTemplate: (templateId: string) => void

  // Eating Slots CRUD
  addEatingSlot: (slot: EatingSlot) => void
  updateEatingSlot: (id: string, updates: Partial<EatingSlot>) => void
  deleteEatingSlot: (id: string) => void
  reorderEatingSlots: (newSlots: EatingSlot[]) => void

  // Ingredients CRUD + Weighing-Machine Stock Feedback
  addIngredient: (ingredient: Ingredient) => void
  updateIngredient: (id: string, updates: Partial<Ingredient>) => void
  deleteIngredient: (id: string) => void
  weighIngredient: (id: string, stockQuantity: number, expiresAt?: string) => void
  adjustIngredientStock: (id: string, delta: number) => void

  // Pre-Prep Items CRUD
  addPrePrepItem: (item: PrePrepItem) => void
  updatePrePrepItem: (id: string, updates: Partial<PrePrepItem>) => void
  deletePrePrepItem: (id: string) => void

  // Recipes CRUD
  addRecipe: (recipe: Recipe) => void
  updateRecipe: (id: string, updates: Partial<Recipe>) => void
  deleteRecipe: (id: string) => void

  // Week Plan & Date Override Actions (Multi-Recipe + Scaling)
  setSlotRecipe: (dayIndex: number, slotId: string, recipeId?: string, customName?: string) => void
  addSlotRecipe: (dayIndex: number, slotId: string, recipeId: string, date?: string) => void
  removeSlotRecipe: (dayIndex: number, slotId: string, recipeId: string, date?: string) => void
  setSlotRecipes: (dayIndex: number, slotId: string, recipeIds: string[], date?: string) => void
  setSlotPeopleCount: (
    target: { dayIndex?: number; date?: string },
    slotId: string,
    peopleCount: number,
    scaleFactorOverride?: number | null
  ) => void
  setDishOverride: (
    target: { dayIndex?: number; date?: string },
    slotId: string,
    recipeId: string,
    updates: { peopleCount?: number; scaleFactorOverride?: number | null }
  ) => void
  clearDateOverride: (date: string) => void
  randomizeWeekPlan: () => void
  clearDayPlan: (dayIndex: number) => void
  clearWeekPlan: () => void

  // Cooking Feedback & Shopping List Actions
  markMealCooked: (params: {
    date: string
    slotId: string
    peopleCountOverride?: number
    usedOverrides?: Record<string, number>
  }) => void
  setShoppingHorizon: (days: number) => void
  toggleShoppingItem: (key: string, checked?: boolean, boughtQty?: number) => void
  addManualShoppingItem: (item: Omit<ShoppingListManualItem, 'id' | 'checked'>) => void
  toggleManualShoppingItem: (id: string) => void
  removeManualShoppingItem: (id: string) => void
  applyShoppingToInventory: (baseDate: string) => void
}

function getMenuSnapshot(state: MenuStore) {
  return {
    ingredients: state.ingredients,
    prePrepItems: state.prePrepItems,
    recipes: state.recipes,
    eatingSlots: state.eatingSlots,
    dayMenuTemplates: state.dayMenuTemplates,
    weekPlan: state.weekPlan,
    dateOverrides: state.dateOverrides,
    shoppingList: state.shoppingList,
    cookedLogs: state.cookedLogs,
  }
}

export const useMenuStore = create<MenuStore>()(
  persist(
    (set, get) => ({
      ingredients: [],
      prePrepItems: [],
      recipes: [],
      eatingSlots: DEFAULT_EATING_SLOTS,
      dayMenuTemplates: [],
      weekPlan: createEmptyWeekPlan(),
      dateOverrides: {},
      shoppingList: createDefaultShoppingListState(),
      cookedLogs: [],

      saveDayAsTemplate: (dayIndex, templateName) =>
        set((state) => {
          const dayPlan = state.weekPlan[dayIndex]
          if (!dayPlan || !templateName.trim()) return state

          const slotsCopy: Record<string, DayMealSlot> = {}
          const activeSlots = dayPlan.slots || {}
          Object.keys(activeSlots).forEach((slotId) => {
            const slot = activeSlots[slotId]
            const rIds = getSlotRecipeIds(slot)
            slotsCopy[slotId] = {
              recipeId: rIds[0],
              recipeIds: [...rIds],
              dishes: slot?.dishes ? structuredClone(slot.dishes) : undefined,
              peopleCount: slot?.peopleCount,
              scaleFactorOverride: slot?.scaleFactorOverride,
              customName: slot?.customName,
            }
          })

          const newTemplate: DayMenuTemplate = {
            id: crypto.randomUUID(),
            name: templateName.trim(),
            slots: slotsCopy,
          }

          return {
            dayMenuTemplates: [...(state.dayMenuTemplates || []), newTemplate],
          }
        }),

      applyTemplateToDay: (dayIndex, templateId) =>
        set((state) => {
          const template = (state.dayMenuTemplates || []).find((t) => t.id === templateId)
          if (!template) return state

          const currentDay = state.weekPlan[dayIndex] || {
            dayIndex,
            dayName: MENU_DAY_NAMES[dayIndex] || `Day ${dayIndex + 1}`,
            slots: {},
          }

          const appliedSlots: Record<string, DayMealSlot> = {}
          Object.keys(template.slots).forEach((slotId) => {
            const slot = template.slots[slotId]
            const rIds = getSlotRecipeIds(slot)
            appliedSlots[slotId] = {
              recipeId: rIds[0],
              recipeIds: [...rIds],
              dishes: slot?.dishes ? structuredClone(slot.dishes) : undefined,
              peopleCount: slot?.peopleCount,
              scaleFactorOverride: slot?.scaleFactorOverride,
              customName: slot?.customName,
            }
          })

          return {
            weekPlan: {
              ...state.weekPlan,
              [dayIndex]: {
                ...currentDay,
                slots: appliedSlots,
                breakfast: appliedSlots['breakfast'],
                lunch: appliedSlots['lunch'],
                dinner: appliedSlots['dinner'],
                snack: appliedSlots['snack'],
              },
            },
          }
        }),

      deleteDayMenuTemplate: (templateId) =>
        set((state) => ({
          dayMenuTemplates: (state.dayMenuTemplates || []).filter((t) => t.id !== templateId),
        })),

      addEatingSlot: (slot) =>
        set((state) => ({ eatingSlots: [...state.eatingSlots, slot] })),

      updateEatingSlot: (id, updates) =>
        set((state) => ({
          eatingSlots: state.eatingSlots.map((s) => (s.id === id ? { ...s, ...updates } : s)),
        })),

      deleteEatingSlot: (id) =>
        set((state) => ({
          eatingSlots: state.eatingSlots.filter((s) => s.id !== id),
        })),

      reorderEatingSlots: (newSlots) => set({ eatingSlots: newSlots }),

      addIngredient: (ingredient) =>
        set((state) => ({
          ingredients: [...state.ingredients, { stockQuantity: 0, ...ingredient }],
        })),

      updateIngredient: (id, updates) =>
        set((state) => ({
          ingredients: state.ingredients.map((item) => (item.id === id ? { ...item, ...updates } : item)),
        })),

      deleteIngredient: (id) =>
        set((state) => ({
          ingredients: state.ingredients.filter((item) => item.id !== id),
        })),

      weighIngredient: (id, stockQuantity, expiresAt) =>
        set((state) => ({
          ingredients: state.ingredients.map((item) =>
            item.id === id
              ? {
                  ...item,
                  stockQuantity: Math.max(0, Math.round(stockQuantity * 100) / 100),
                  lastWeighedAt: new Date().toISOString(),
                  ...(expiresAt !== undefined ? { expiresAt: expiresAt || undefined } : {}),
                }
              : item
          ),
        })),

      adjustIngredientStock: (id, delta) =>
        set((state) => ({
          ingredients: state.ingredients.map((item) =>
            item.id === id
              ? {
                  ...item,
                  stockQuantity: Math.max(
                    0,
                    Math.round(((item.stockQuantity ?? 0) + delta) * 100) / 100
                  ),
                  lastWeighedAt: new Date().toISOString(),
                }
              : item
          ),
        })),

      addPrePrepItem: (item) =>
        set((state) => ({ prePrepItems: [...state.prePrepItems, item] })),

      updatePrePrepItem: (id, updates) =>
        set((state) => ({
          prePrepItems: state.prePrepItems.map((item) => (item.id === id ? { ...item, ...updates } : item)),
        })),

      deletePrePrepItem: (id) =>
        set((state) => ({
          prePrepItems: state.prePrepItems.filter((item) => item.id !== id),
        })),

      addRecipe: (recipe) =>
        set((state) => ({ recipes: [...state.recipes, recipe] })),

      updateRecipe: (id, updates) =>
        set((state) => ({
          recipes: state.recipes.map((item) => (item.id === id ? { ...item, ...updates } : item)),
        })),

      deleteRecipe: (id) =>
        set((state) => ({
          recipes: state.recipes.filter((item) => item.id !== id),
        })),

      setSlotRecipe: (dayIndex, slotId, recipeId, customName) =>
        set((state) =>
          applySlotMutation(getMenuSnapshot(state), { dayIndex }, slotId, (cur) => ({
            ...cur,
            dishes: recipeId ? [{ recipeId, peopleCount: cur.peopleCount }] : [],
            customName,
          }))
        ),

      addSlotRecipe: (dayIndex, slotId, recipeId, date) =>
        set((state) =>
          applySlotMutation(getMenuSnapshot(state), date ? { date } : { dayIndex }, slotId, (cur) => {
            if (cur.dishes.some((d) => d.recipeId === recipeId)) return cur
            return {
              ...cur,
              dishes: [...cur.dishes, { recipeId, peopleCount: cur.peopleCount }],
            }
          })
        ),

      removeSlotRecipe: (dayIndex, slotId, recipeId, date) =>
        set((state) =>
          applySlotMutation(getMenuSnapshot(state), date ? { date } : { dayIndex }, slotId, (cur) => ({
            ...cur,
            dishes: cur.dishes.filter((d) => d.recipeId !== recipeId),
          }))
        ),

      setSlotRecipes: (dayIndex, slotId, recipeIds, date) =>
        set((state) =>
          applySlotMutation(getMenuSnapshot(state), date ? { date } : { dayIndex }, slotId, (cur) => ({
            ...cur,
            dishes: recipeIds.map((recipeId): DaySlotDish => ({ recipeId, peopleCount: cur.peopleCount })),
          }))
        ),

      setSlotPeopleCount: (target, slotId, peopleCount, scaleFactorOverride) =>
        set((state) =>
          applySlotMutation(getMenuSnapshot(state), target, slotId, (cur) => {
            const p = Math.max(0.25, peopleCount || 1)
            return {
              ...cur,
              peopleCount: p,
              ...(scaleFactorOverride !== undefined ? { scaleFactorOverride } : {}),
              dishes: cur.dishes.map((d) => ({
                ...d,
                peopleCount: p,
                ...(scaleFactorOverride !== undefined
                  ? {
                      scaleFactorOverride:
                        scaleFactorOverride === null ? undefined : scaleFactorOverride,
                    }
                  : {}),
              })),
            }
          })
        ),

      setDishOverride: (target, slotId, recipeId, updates) =>
        set((state) =>
          applySlotMutation(getMenuSnapshot(state), target, slotId, (cur) => ({
            ...cur,
            dishes: cur.dishes.map((d) =>
              d.recipeId === recipeId
                ? {
                    ...d,
                    ...(updates.peopleCount !== undefined
                      ? { peopleCount: Math.max(0.25, updates.peopleCount || 1) }
                      : {}),
                    ...(updates.scaleFactorOverride !== undefined
                      ? {
                          scaleFactorOverride:
                            updates.scaleFactorOverride === null
                              ? undefined
                              : updates.scaleFactorOverride,
                        }
                      : {}),
                  }
                : d
            ),
          }))
        ),

      clearDateOverride: (date) =>
        set((state) => {
          const { [date]: _removed, ...rest } = state.dateOverrides
          return { dateOverrides: rest }
        }),

      randomizeWeekPlan: () => {
        const { recipes, eatingSlots } = get()
        if (recipes.length === 0) return

        const rawSlots = eatingSlots.length > 0 ? eatingSlots : DEFAULT_EATING_SLOTS
        const activeSlots = [...rawSlots].sort((a, b) => {
          const timeA = a.scheduledTime || '99:99'
          const timeB = b.scheduledTime || '99:99'
          return timeA.localeCompare(timeB)
        })
        const newPlan = createEmptyWeekPlan(activeSlots)

        MENU_DAY_NAMES.forEach((_dayName, dayIndex) => {
          activeSlots.forEach((slot) => {
            const available = recipes.filter((r) => r.mealGroup === slot.id)
            const pool = available.length > 0 ? available : recipes
            const randomIndex = Math.floor(Math.random() * pool.length)
            const selected = pool[randomIndex]
            if (selected) {
              if (!newPlan[dayIndex].slots) newPlan[dayIndex].slots = {}
              const slotVal: DayMealSlot = {
                recipeId: selected.id,
                recipeIds: [selected.id],
                dishes: [{ recipeId: selected.id, peopleCount: 1 }],
                peopleCount: 1,
              }
              newPlan[dayIndex].slots[slot.id] = slotVal
              if (slot.id === 'breakfast') newPlan[dayIndex].breakfast = slotVal
              if (slot.id === 'lunch') newPlan[dayIndex].lunch = slotVal
              if (slot.id === 'dinner') newPlan[dayIndex].dinner = slotVal
              if (slot.id === 'snack') newPlan[dayIndex].snack = slotVal
            }
          })
        })

        set({ weekPlan: newPlan })
      },

      clearDayPlan: (dayIndex) => {
        const { eatingSlots, weekPlan } = get()
        const rawSlots = eatingSlots.length > 0 ? eatingSlots : DEFAULT_EATING_SLOTS
        const emptySlots: Record<string, DayMealSlot> = {}
        rawSlots.forEach((slot) => {
          emptySlots[slot.id] = { recipeIds: [], dishes: [], peopleCount: 1 }
        })

        const currentDay = weekPlan[dayIndex] || {
          dayIndex,
          dayName: MENU_DAY_NAMES[dayIndex] || `Day ${dayIndex + 1}`,
          slots: {},
        }

        set({
          weekPlan: {
            ...weekPlan,
            [dayIndex]: {
              ...currentDay,
              slots: emptySlots,
              breakfast: emptySlots['breakfast'],
              lunch: emptySlots['lunch'],
              dinner: emptySlots['dinner'],
              snack: emptySlots['snack'],
            },
          },
        })
      },

      clearWeekPlan: () => {
        const { eatingSlots } = get()
        set({ weekPlan: createEmptyWeekPlan(eatingSlots) })
      },

      markMealCooked: (params) =>
        set((state) => {
          const res = applyMarkMealCooked(getMenuSnapshot(state), params)
          return {
            ingredients: res.ingredients,
            cookedLogs: res.cookedLogs,
          }
        }),

      setShoppingHorizon: (days) =>
        set((state) => ({
          shoppingList: {
            ...state.shoppingList,
            horizonDays: Math.min(30, Math.max(1, Math.round(days))),
          },
        })),

      toggleShoppingItem: (key, checked, boughtQty) =>
        set((state) => {
          const existing = state.shoppingList.purchasedMap[key]
          const nextChecked = checked !== undefined ? checked : !existing?.checked
          const nextMap = { ...state.shoppingList.purchasedMap }
          if (!nextChecked && boughtQty === undefined) {
            delete nextMap[key]
          } else {
            nextMap[key] = {
              checked: nextChecked,
              ...(boughtQty !== undefined ? { boughtQty } : existing?.boughtQty !== undefined ? { boughtQty: existing.boughtQty } : {}),
            }
          }
          return {
            shoppingList: {
              ...state.shoppingList,
              purchasedMap: nextMap,
            },
          }
        }),

      addManualShoppingItem: (item) =>
        set((state) => ({
          shoppingList: {
            ...state.shoppingList,
            manualItems: [
              ...state.shoppingList.manualItems,
              { ...item, id: crypto.randomUUID(), checked: false },
            ],
          },
        })),

      toggleManualShoppingItem: (id) =>
        set((state) => ({
          shoppingList: {
            ...state.shoppingList,
            manualItems: state.shoppingList.manualItems.map((m) =>
              m.id === id ? { ...m, checked: !m.checked } : m
            ),
          },
        })),

      removeManualShoppingItem: (id) =>
        set((state) => ({
          shoppingList: {
            ...state.shoppingList,
            manualItems: state.shoppingList.manualItems.filter((m) => m.id !== id),
          },
        })),

      applyShoppingToInventory: (baseDate) =>
        set((state) => {
          const res = applyShoppingRestock(getMenuSnapshot(state), baseDate)
          return {
            ingredients: res.ingredients,
            shoppingList: res.shoppingList,
          }
        }),
    }),
    {
      name: 'to-live-menu',
      version: 2,
      migrate: (persistedState: any) => normalizeMenuPersistedState(persistedState),
    }
  )
)
