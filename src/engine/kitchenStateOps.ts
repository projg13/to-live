import type {
  DayMealSlot,
  DayMenuPlan,
  DayMenuTemplate,
  DaySlotDish,
  EatingSlot,
  Ingredient,
  MealCookedLog,
  PrePrepItem,
  Recipe,
  ShoppingListManualItem,
  ShoppingListState,
  WeekMenuPlan,
} from '../types/menu.ts'
import { getSlotDishes, getSlotRecipeIds } from '../types/menu.ts'
import {
  analyzeKitchenPlan,
  computeScaleMultiplier,
  dateStrToMenuDayIndex,
  resolveEffectiveScalingRule,
  resolveSlotForDayPlan,
  roundQty,
} from './kitchenEngine.ts'

export const MENU_DAY_NAMES = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
]

export const DEFAULT_EATING_SLOTS: EatingSlot[] = [
  { id: 'breakfast', name: 'Breakfast', scheduledTime: '08:00', icon: '🌅' },
  { id: 'lunch', name: 'Lunch', scheduledTime: '13:00', icon: '☀️' },
  { id: 'snack', name: 'Snacks', scheduledTime: '17:00', icon: '🍿' },
  { id: 'dinner', name: 'Dinner', scheduledTime: '20:00', icon: '🌙' },
]

export interface MenuDataState {
  ingredients: Ingredient[]
  prePrepItems: PrePrepItem[]
  recipes: Recipe[]
  eatingSlots: EatingSlot[]
  dayMenuTemplates: DayMenuTemplate[]
  weekPlan: WeekMenuPlan
  dateOverrides: Record<string, DayMenuPlan>
  shoppingList: ShoppingListState
  cookedLogs: MealCookedLog[]
}

export function createDefaultShoppingListState(): ShoppingListState {
  return {
    horizonDays: 7,
    purchasedMap: {},
    manualItems: [],
  }
}

export function createEmptyWeekPlan(slotsList: EatingSlot[] = DEFAULT_EATING_SLOTS): WeekMenuPlan {
  const plan: WeekMenuPlan = {}
  MENU_DAY_NAMES.forEach((dayName, dayIndex) => {
    const slotsMap: Record<string, DayMealSlot> = {}
    slotsList.forEach((slot) => {
      slotsMap[slot.id] = { recipeIds: [], dishes: [], peopleCount: 1 }
    })
    plan[dayIndex] = {
      dayIndex,
      dayName,
      slots: slotsMap,
      breakfast: slotsMap['breakfast'],
      lunch: slotsMap['lunch'],
      dinner: slotsMap['dinner'],
      snack: slotsMap['snack'],
    }
  })
  return plan
}

export function createDefaultMenuDataState(): MenuDataState {
  return {
    ingredients: [],
    prePrepItems: [],
    recipes: [],
    eatingSlots: structuredClone(DEFAULT_EATING_SLOTS),
    dayMenuTemplates: [],
    weekPlan: createEmptyWeekPlan(),
    dateOverrides: {},
    shoppingList: createDefaultShoppingListState(),
    cookedLogs: [],
  }
}

function normalizeSlotObject(slot: Partial<DayMealSlot> | undefined): DayMealSlot {
  const dishes = getSlotDishes(slot as DayMealSlot | undefined)
  const recipeIds = dishes.map((d) => d.recipeId)
  return {
    ...(slot ?? {}),
    recipeId: recipeIds[0],
    recipeIds,
    dishes,
    peopleCount: slot?.peopleCount && slot.peopleCount > 0 ? slot.peopleCount : 1,
  }
}

export function normalizeMenuPersistedState(raw: Partial<MenuDataState> | undefined): MenuDataState {
  const defaults = createDefaultMenuDataState()
  if (!raw || typeof raw !== 'object') return defaults

  const eatingSlots =
    Array.isArray(raw.eatingSlots) && raw.eatingSlots.length > 0
      ? raw.eatingSlots
      : defaults.eatingSlots

  const weekPlan: WeekMenuPlan = createEmptyWeekPlan(eatingSlots)
  if (raw.weekPlan && typeof raw.weekPlan === 'object') {
    for (const [k, dp] of Object.entries(raw.weekPlan)) {
      const idx = Number(k)
      if (!Number.isInteger(idx) || idx < 0 || idx > 6 || !dp) continue
      const normalizedSlots: Record<string, DayMealSlot> = {}
      const rawSlots = dp.slots ?? {
        breakfast: dp.breakfast,
        lunch: dp.lunch,
        dinner: dp.dinner,
        snack: dp.snack,
      }
      for (const [slotId, slotVal] of Object.entries(rawSlots)) {
        normalizedSlots[slotId] = normalizeSlotObject(slotVal)
      }
      weekPlan[idx] = {
        dayIndex: idx,
        dayName: dp.dayName || MENU_DAY_NAMES[idx] || `Day ${idx + 1}`,
        slots: normalizedSlots,
        breakfast: normalizedSlots['breakfast'],
        lunch: normalizedSlots['lunch'],
        dinner: normalizedSlots['dinner'],
        snack: normalizedSlots['snack'],
      }
    }
  }

  const dateOverrides: Record<string, DayMenuPlan> = {}
  if (raw.dateOverrides && typeof raw.dateOverrides === 'object') {
    for (const [dateStr, dp] of Object.entries(raw.dateOverrides)) {
      if (!dp || typeof dp !== 'object') continue
      const normalizedSlots: Record<string, DayMealSlot> = {}
      for (const [slotId, slotVal] of Object.entries(dp.slots ?? {})) {
        normalizedSlots[slotId] = normalizeSlotObject(slotVal)
      }
      dateOverrides[dateStr] = {
        dayIndex: dp.dayIndex ?? dateStrToMenuDayIndex(dateStr),
        dayName: dp.dayName || MENU_DAY_NAMES[dateStrToMenuDayIndex(dateStr)] || dateStr,
        slots: normalizedSlots,
      }
    }
  }

  const ingredients = Array.isArray(raw.ingredients)
    ? raw.ingredients.map((i) => ({ ...i, stockQuantity: i.stockQuantity ?? 0 }))
    : []

  const recipes = Array.isArray(raw.recipes)
    ? raw.recipes.map((r) => ({
        ...r,
        ingredients: Array.isArray(r.ingredients) ? r.ingredients : [],
        prePrepItems: Array.isArray(r.prePrepItems) ? r.prePrepItems : [],
      }))
    : []

  const sl = raw.shoppingList
  const shoppingList: ShoppingListState = {
    horizonDays: sl?.horizonDays && sl.horizonDays >= 1 ? sl.horizonDays : 7,
    purchasedMap: sl?.purchasedMap && typeof sl.purchasedMap === 'object' ? sl.purchasedMap : {},
    manualItems: Array.isArray(sl?.manualItems) ? sl.manualItems : [],
  }

  return {
    ingredients,
    prePrepItems: Array.isArray(raw.prePrepItems) ? raw.prePrepItems : [],
    recipes,
    eatingSlots,
    dayMenuTemplates: Array.isArray(raw.dayMenuTemplates) ? raw.dayMenuTemplates : [],
    weekPlan,
    dateOverrides,
    shoppingList,
    cookedLogs: Array.isArray(raw.cookedLogs) ? raw.cookedLogs : [],
  }
}

export function buildUpdatedSlot(
  existing: DayMealSlot | undefined,
  updater: (current: {
    dishes: DaySlotDish[]
    peopleCount: number
    scaleFactorOverride?: number
    customName?: string
  }) => {
    dishes: DaySlotDish[]
    peopleCount?: number
    scaleFactorOverride?: number | null
    customName?: string
  }
): DayMealSlot {
  const curDishes = getSlotDishes(existing)
  const next = updater({
    dishes: curDishes,
    peopleCount: existing?.peopleCount && existing.peopleCount > 0 ? existing.peopleCount : 1,
    scaleFactorOverride: existing?.scaleFactorOverride,
    customName: existing?.customName,
  })
  const cleanDishes = next.dishes.filter((d) => Boolean(d.recipeId))
  const recipeIds = cleanDishes.map((d) => d.recipeId)
  const peopleCount = next.peopleCount && next.peopleCount > 0 ? next.peopleCount : 1
  const scaleFactorOverride =
    next.scaleFactorOverride === null
      ? undefined
      : next.scaleFactorOverride !== undefined
      ? next.scaleFactorOverride
      : existing?.scaleFactorOverride

  return {
    ...existing,
    recipeId: recipeIds[0],
    recipeIds,
    dishes: cleanDishes,
    peopleCount,
    ...(scaleFactorOverride !== undefined ? { scaleFactorOverride } : {}),
    ...(next.customName !== undefined ? { customName: next.customName } : {}),
  }
}

export function cloneDayPlanFromWeek(
  state: MenuDataState,
  dateStr: string
): DayMenuPlan {
  const existingOverride = state.dateOverrides[dateStr]
  if (existingOverride) return structuredClone(existingOverride)
  const dayIdx = dateStrToMenuDayIndex(dateStr)
  const baseDay = state.weekPlan[dayIdx]
  if (baseDay) {
    const clonedSlots: Record<string, DayMealSlot> = {}
    for (const [sid, s] of Object.entries(baseDay.slots ?? {})) {
      clonedSlots[sid] = normalizeSlotObject(s)
    }
    return {
      dayIndex: dayIdx,
      dayName: MENU_DAY_NAMES[dayIdx] || dateStr,
      slots: clonedSlots,
    }
  }
  return {
    dayIndex: dayIdx,
    dayName: MENU_DAY_NAMES[dayIdx] || dateStr,
    slots: {},
  }
}

export function applySlotMutation(
  state: MenuDataState,
  target: { dayIndex?: number; date?: string },
  slotId: string,
  updater: Parameters<typeof buildUpdatedSlot>[1]
): Pick<MenuDataState, 'weekPlan' | 'dateOverrides'> {
  if (target.date) {
    const base = cloneDayPlanFromWeek(state, target.date)
    const updatedSlot = buildUpdatedSlot(resolveSlotForDayPlan(base, slotId), updater)
    return {
      weekPlan: state.weekPlan,
      dateOverrides: {
        ...state.dateOverrides,
        [target.date]: {
          ...base,
          slots: { ...base.slots, [slotId]: updatedSlot },
        },
      },
    }
  }

  const dayIndex = target.dayIndex ?? 0
  const currentDay = state.weekPlan[dayIndex] || {
    dayIndex,
    dayName: MENU_DAY_NAMES[dayIndex] || `Day ${dayIndex + 1}`,
    slots: {},
  }
  const existingSlot = resolveSlotForDayPlan(currentDay, slotId)
  const updatedSlot = buildUpdatedSlot(existingSlot, updater)
  const updatedSlots = { ...(currentDay.slots || {}), [slotId]: updatedSlot }

  return {
    dateOverrides: state.dateOverrides,
    weekPlan: {
      ...state.weekPlan,
      [dayIndex]: {
        ...currentDay,
        slots: updatedSlots,
        ...(slotId === 'breakfast' ? { breakfast: updatedSlot } : {}),
        ...(slotId === 'lunch' ? { lunch: updatedSlot } : {}),
        ...(slotId === 'dinner' ? { dinner: updatedSlot } : {}),
        ...(slotId === 'snack' ? { snack: updatedSlot } : {}),
      },
    },
  }
}

export function applyMarkMealCooked(
  state: MenuDataState,
  params: {
    date: string
    slotId: string
    peopleCountOverride?: number
    usedOverrides?: Record<string, number>
    cookedAt?: string
  }
): {
  ingredients: Ingredient[]
  cookedLogs: MealCookedLog[]
  deducted: Array<{ ingredientId: string; name: string; unit: string; deducted: number; newStock: number }>
  recipeIds: string[]
} {
  const menuIdx = dateStrToMenuDayIndex(params.date)
  const dayPlan = state.dateOverrides[params.date] ?? state.weekPlan[menuIdx]
  const slotData = resolveSlotForDayPlan(dayPlan, params.slotId)
  const dishes = getSlotDishes(slotData)
  const ingMap = new Map(state.ingredients.map((i) => [i.id, i]))
  const recipeMap = new Map(state.recipes.map((r) => [r.id, r]))

  const toDeduct: Record<string, number> = {}
  const recipeIds: string[] = []
  let effectivePeople = params.peopleCountOverride ?? slotData?.peopleCount ?? 1

  for (const dish of dishes) {
    const recipe = recipeMap.get(dish.recipeId)
    if (!recipe) continue
    recipeIds.push(recipe.id)
    const pCount =
      params.peopleCountOverride !== undefined
        ? params.peopleCountOverride
        : dish.peopleCount && dish.peopleCount > 0
        ? dish.peopleCount
        : 1
    effectivePeople = pCount
    for (const rIng of recipe.ingredients) {
      const ing = ingMap.get(rIng.ingredientId)
      if (!ing) continue
      const rule = resolveEffectiveScalingRule(rIng, ing)
      const mult = computeScaleMultiplier(pCount, rule, dish.scaleFactorOverride)
      const qty = roundQty(Math.max(0, rIng.quantity) * mult)
      toDeduct[ing.id] = roundQty((toDeduct[ing.id] ?? 0) + qty)
    }
  }

  if (params.usedOverrides) {
    for (const [ingId, qty] of Object.entries(params.usedOverrides)) {
      if (Number.isFinite(qty) && qty >= 0) {
        toDeduct[ingId] = roundQty(qty)
      }
    }
  }

  const nowIso = params.cookedAt ?? new Date().toISOString()
  const deducted: Array<{ ingredientId: string; name: string; unit: string; deducted: number; newStock: number }> = []
  const nextIngredients = state.ingredients.map((ing) => {
    const amt = toDeduct[ing.id]
    if (!amt || amt <= 0) return ing
    const prevStock = Math.max(0, ing.stockQuantity ?? 0)
    const nextStock = roundQty(Math.max(0, prevStock - amt))
    deducted.push({
      ingredientId: ing.id,
      name: ing.name,
      unit: ing.unit,
      deducted: amt,
      newStock: nextStock,
    })
    return {
      ...ing,
      stockQuantity: nextStock,
      lastWeighedAt: nowIso,
    }
  })

  const logEntry: MealCookedLog = {
    id: crypto.randomUUID(),
    date: params.date,
    slotId: params.slotId,
    peopleCount: effectivePeople,
    recipeIds,
    cookedAt: nowIso,
  }

  const nextLogs = [
    ...state.cookedLogs.filter((l) => !(l.date === params.date && l.slotId === params.slotId)),
    logEntry,
  ]

  return {
    ingredients: nextIngredients,
    cookedLogs: nextLogs,
    deducted,
    recipeIds,
  }
}

export function applyShoppingRestock(
  state: MenuDataState,
  baseDate: string,
  nowIso: string = new Date().toISOString()
): {
  ingredients: Ingredient[]
  shoppingList: ShoppingListState
  restocked: Array<{ ingredientId?: string; name: string; addedQty: number; unit: string }>
} {
  const analysis = analyzeKitchenPlan({
    ingredients: state.ingredients,
    prePrepItems: state.prePrepItems,
    recipes: state.recipes,
    eatingSlots: state.eatingSlots,
    weekPlan: state.weekPlan,
    dateOverrides: state.dateOverrides,
    shoppingList: state.shoppingList,
    cookedLogs: state.cookedLogs,
    baseDate,
  })

  const additionsByIng: Record<string, number> = {}
  const restocked: Array<{ ingredientId?: string; name: string; addedQty: number; unit: string }> = []
  const nextPurchasedMap = { ...state.shoppingList.purchasedMap }

  for (const item of analysis.shoppingItems) {
    if (!item.checked) continue
    const added = roundQty(
      item.boughtQty !== undefined && item.boughtQty > 0 ? item.boughtQty : item.toBuyNormal
    )
    if (added > 0) {
      additionsByIng[item.ingredientId] = roundQty((additionsByIng[item.ingredientId] ?? 0) + added)
      restocked.push({
        ingredientId: item.ingredientId,
        name: item.name,
        addedQty: added,
        unit: item.unit,
      })
    }
    delete nextPurchasedMap[item.key]
  }

  const remainingManual: ShoppingListManualItem[] = []
  for (const mItem of state.shoppingList.manualItems) {
    if (mItem.checked) {
      if (mItem.ingredientId && mItem.quantity > 0) {
        additionsByIng[mItem.ingredientId] = roundQty(
          (additionsByIng[mItem.ingredientId] ?? 0) + mItem.quantity
        )
      }
      restocked.push({
        ingredientId: mItem.ingredientId,
        name: mItem.name,
        addedQty: roundQty(mItem.quantity),
        unit: mItem.unit,
      })
    } else {
      remainingManual.push(mItem)
    }
  }

  const nextIngredients = state.ingredients.map((ing) => {
    const add = additionsByIng[ing.id]
    if (!add || add <= 0) return ing
    return {
      ...ing,
      stockQuantity: roundQty(Math.max(0, ing.stockQuantity ?? 0) + add),
      lastWeighedAt: nowIso,
    }
  })

  return {
    ingredients: nextIngredients,
    shoppingList: {
      ...state.shoppingList,
      purchasedMap: nextPurchasedMap,
      manualItems: remainingManual,
    },
    restocked,
  }
}

export function getDayPlanSlotRecipeIdsForLegacy(dayPlan: DayMenuPlan | undefined, slotId: string): string[] {
  return getSlotRecipeIds(resolveSlotForDayPlan(dayPlan, slotId))
}
