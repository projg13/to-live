import type {
  DayMealSlot,
  DayMenuPlan,
  EatingSlot,
  Ingredient,
  IngredientScalingRule,
  MealCookedLog,
  PrePrepItem,
  Recipe,
  RecipeIngredient,
  ShoppingListState,
  WeekMenuPlan,
} from '../types/menu.ts'
import { getSlotDishes } from '../types/menu.ts'

export const SUBLINEAR_CATEGORY_PATTERN =
  /spice|seasoning|herb|condiment|oil|ghee|butter|fat|sauce|masala|salt/i

export type KitchenStatusLevel = 'ok' | 'tight' | 'wall'

export interface IngredientRunwaySummary {
  ingredientId: string
  name: string
  category: string
  unit: string
  stockQuantity: number
  lastWeighedAt?: string
  expiresAt?: string
  daysUntilExpiry: number | null
  neededNormalHorizon: number
  neededMinHorizon: number
  shortfallNormalHorizon: number
  shortfallMinHorizon: number
  normalCoveredDays: number
  minCoveredDays: number
  /** Full days before hitting a minimum wall over a 30-day rolling projection (null if unused). */
  estimatedRunwayDays: number | null
  status: KitchenStatusLevel
  wallFirstHit: {
    date: string
    dayOffset: number
    slotId: string
    slotName: string
    recipeTitle: string
    shortfallMin: number
  } | null
  surplusAlert: {
    expiresAt: string
    daysUntilExpiry: number
    plannedUseBeforeExpiry: number
    unplannedLeftover: number
  } | null
}

export interface DishIngredientEval {
  ingredientId: string
  name: string
  unit: string
  normalNeeded: number
  minNeeded: number
  scaleMultiplier: number
  availableBefore: number
  status: KitchenStatusLevel
  shortfallMin: number
}

export interface DishEvaluation {
  date: string
  dayOffset: number
  slotId: string
  slotName: string
  recipeId: string
  recipeTitle: string
  peopleCount: number
  scaleFactorOverride?: number
  status: KitchenStatusLevel
  ingredients: DishIngredientEval[]
}

export interface WallWarning {
  date: string
  dayOffset: number
  slotId: string
  slotName: string
  recipeId: string
  recipeTitle: string
  peopleCount: number
  shortages: {
    ingredientId: string
    ingredientName: string
    unit: string
    minNeeded: number
    availableForThisDish: number
    shortfallMin: number
  }[]
}

export interface ComputedShoppingItem {
  key: string
  ingredientId: string
  name: string
  category: string
  unit: string
  stockQuantity: number
  neededNormal: number
  neededMin: number
  toBuyNormal: number
  toBuyMin: number
  priority: 'urgent' | 'top-up'
  checked: boolean
  boughtQty?: number
}

export interface KitchenAnalysisResult {
  baseDate: string
  horizonDays: number
  wallWarnings: WallWarning[]
  tightDishesCount: number
  dishEvaluations: DishEvaluation[]
  ingredientRunways: IngredientRunwaySummary[]
  shoppingItems: ComputedShoppingItem[]
  surplusAlerts: IngredientRunwaySummary[]
}

export function roundQty(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(value * 100) / 100
}

export function getCategoryDefaultScaling(category: string): IngredientScalingRule {
  if (SUBLINEAR_CATEGORY_PATTERN.test(category || '')) {
    return { mode: 'power', exponent: 0.65 }
  }
  return { mode: 'linear' }
}

export function resolveEffectiveScalingRule(
  recipeIng: Pick<RecipeIngredient, 'scaling'>,
  ing?: Pick<Ingredient, 'defaultScaling' | 'category'>
): IngredientScalingRule {
  if (recipeIng.scaling) return recipeIng.scaling
  if (ing?.defaultScaling) return ing.defaultScaling
  return getCategoryDefaultScaling(ing?.category ?? '')
}

export function computeScaleMultiplier(
  peopleCount: number,
  rule: IngredientScalingRule,
  scaleFactorOverride?: number
): number {
  if (scaleFactorOverride !== undefined && Number.isFinite(scaleFactorOverride) && scaleFactorOverride > 0) {
    return roundQty(scaleFactorOverride)
  }
  const p = Math.max(0.25, peopleCount || 1)
  if (rule.mode === 'fixed') return 1
  if (rule.mode === 'table' && rule.table && Object.keys(rule.table).length > 0) {
    if (rule.table[p] !== undefined) return roundQty(rule.table[p])
    const roundedP = Math.round(p)
    if (rule.table[roundedP] !== undefined && Math.abs(roundedP - p) < 0.01) {
      return roundQty(rule.table[roundedP])
    }
    const keys = Object.keys(rule.table)
      .map(Number)
      .filter((k) => Number.isFinite(k) && k > 0)
      .sort((a, b) => a - b)
    if (keys.length > 0) {
      if (p < keys[0]) return roundQty((rule.table[keys[0]] / keys[0]) * p)
      const last = keys[keys.length - 1]
      if (p > last) return roundQty((rule.table[last] / last) * p)
      for (let i = 0; i < keys.length - 1; i++) {
        const k1 = keys[i]
        const k2 = keys[i + 1]
        if (p >= k1 && p <= k2) {
          const t = (p - k1) / (k2 - k1)
          return roundQty(rule.table[k1] + t * (rule.table[k2] - rule.table[k1]))
        }
      }
    }
  }
  if (rule.mode === 'power') {
    const exp = rule.exponent !== undefined && Number.isFinite(rule.exponent) ? rule.exponent : 0.65
    return roundQty(Math.pow(p, exp))
  }
  return roundQty(p)
}

export function addDaysIso(baseDateStr: string, offsetDays: number): string {
  const [y, m, d] = baseDateStr.split('-').map(Number)
  const utc = Date.UTC(y, (m || 1) - 1, (d || 1) + offsetDays)
  return new Date(utc).toISOString().slice(0, 10)
}

export function diffDaysIso(fromDateStr: string, toDateStr: string): number {
  const [y1, m1, d1] = fromDateStr.split('-').map(Number)
  const [y2, m2, d2] = toDateStr.split('-').map(Number)
  const ms1 = Date.UTC(y1, (m1 || 1) - 1, d1 || 1)
  const ms2 = Date.UTC(y2, (m2 || 1) - 1, d2 || 1)
  return Math.round((ms2 - ms1) / 86400000)
}

/** Maps YYYY-MM-DD to MenuStore weekday index (0 = Monday .. 6 = Sunday). */
export function dateStrToMenuDayIndex(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number)
  const utcDay = new Date(Date.UTC(y, (m || 1) - 1, d || 1)).getUTCDay()
  return (utcDay + 6) % 7
}

export function getSortedEatingSlots(slots?: EatingSlot[]): EatingSlot[] {
  if (!slots || slots.length === 0) return []
  return [...slots].sort((a, b) => (a.scheduledTime || '99:99').localeCompare(b.scheduledTime || '99:99'))
}

export function resolveSlotForDayPlan(dayPlan: DayMenuPlan | undefined, slotId: string): DayMealSlot | undefined {
  if (!dayPlan) return undefined
  if (dayPlan.slots && dayPlan.slots[slotId]) return dayPlan.slots[slotId]
  return (dayPlan as unknown as Record<string, DayMealSlot | undefined>)[slotId]
}

export function resolveIngredientExpiryDate(ing: Ingredient, baseDate: string): string | undefined {
  if (ing.expiresAt && /^\d{4}-\d{2}-\d{2}$/.test(ing.expiresAt)) {
    return ing.expiresAt
  }
  if (ing.shelfLifeDays !== undefined && ing.shelfLifeDays >= 0) {
    const anchorDate =
      ing.lastWeighedAt && /^\d{4}-\d{2}-\d{2}/.test(ing.lastWeighedAt)
        ? ing.lastWeighedAt.slice(0, 10)
        : baseDate
    return addDaysIso(anchorDate, Math.round(ing.shelfLifeDays))
  }
  return undefined
}

export interface KitchenAnalysisInput {
  ingredients: Ingredient[]
  prePrepItems?: PrePrepItem[]
  recipes: Recipe[]
  eatingSlots: EatingSlot[]
  weekPlan: WeekMenuPlan
  dateOverrides?: Record<string, DayMenuPlan>
  shoppingList?: ShoppingListState
  cookedLogs?: MealCookedLog[]
  baseDate?: string
  horizonDays?: number
}

/**
 * Simulates day-by-day kitchen consumption across the lookahead horizon using Auto-Stretch logic:
 * - Only triggers a Wall Warning when cumulative MINIMUM requirement exceeds stocked inventory.
 * - Flags Tight/Reduced dishes when cumulative NORMAL falls short while minimum still passes.
 * - Also computes 30-day rolling runway days, perishability surplus alerts, and shopping shortfalls.
 */
export function analyzeKitchenPlan(input: KitchenAnalysisInput): KitchenAnalysisResult {
  const baseDate = input.baseDate ?? new Date().toISOString().slice(0, 10)
  const horizonDays = Math.min(30, Math.max(1, input.horizonDays ?? input.shoppingList?.horizonDays ?? 7))
  const runwayProjectionDays = Math.max(horizonDays, 30)

  const sortedSlots = getSortedEatingSlots(input.eatingSlots)
  const ingMap = new Map(input.ingredients.map((i) => [i.id, i]))
  const recipeMap = new Map(input.recipes.map((r) => [r.id, r]))
  const cookedKeySet = new Set((input.cookedLogs ?? []).map((l) => `${l.date}:${l.slotId}`))
  const purchasedMap = input.shoppingList?.purchasedMap ?? {}

  const stockByIng: Record<string, number> = {}
  const expiryByIng: Record<string, string | undefined> = {}
  const normalNeededHorizon: Record<string, number> = {}
  const minNeededHorizon: Record<string, number> = {}
  const cumNormal: Record<string, number> = {}
  const cumMin: Record<string, number> = {}
  const normalUsedBeforeExpiry: Record<string, number> = {}
  const normalWallDay: Record<string, number | null> = {}
  const minWallDay: Record<string, number | null> = {}
  const totalUsesOverProjection: Record<string, number> = {}
  const wallFirstHit: Record<string, IngredientRunwaySummary['wallFirstHit']> = {}

  for (const ing of input.ingredients) {
    stockByIng[ing.id] = Math.max(0, ing.stockQuantity ?? 0)
    expiryByIng[ing.id] = resolveIngredientExpiryDate(ing, baseDate)
    normalNeededHorizon[ing.id] = 0
    minNeededHorizon[ing.id] = 0
    cumNormal[ing.id] = 0
    cumMin[ing.id] = 0
    normalUsedBeforeExpiry[ing.id] = 0
    normalWallDay[ing.id] = null
    minWallDay[ing.id] = null
    totalUsesOverProjection[ing.id] = 0
    wallFirstHit[ing.id] = null
  }

  const dishEvaluations: DishEvaluation[] = []
  const wallWarnings: WallWarning[] = []
  let tightDishesCount = 0

  for (let dayOffset = 0; dayOffset < runwayProjectionDays; dayOffset++) {
    const dateStr = addDaysIso(baseDate, dayOffset)
    const menuDayIdx = dateStrToMenuDayIndex(dateStr)
    const dayPlan = input.dateOverrides?.[dateStr] ?? input.weekPlan[menuDayIdx]
    const inHorizon = dayOffset < horizonDays

    for (const slot of sortedSlots) {
      if (dayOffset === 0 && cookedKeySet.has(`${dateStr}:${slot.id}`)) {
        continue
      }

      const slotData = resolveSlotForDayPlan(dayPlan, slot.id)
      const dishes = getSlotDishes(slotData)

      for (const dish of dishes) {
        const recipe = recipeMap.get(dish.recipeId)
        if (!recipe) continue

        const peopleCount = dish.peopleCount && dish.peopleCount > 0 ? dish.peopleCount : 1
        const dishIngEvals: DishIngredientEval[] = []
        const shortages: WallWarning['shortages'] = []
        let dishStatus: KitchenStatusLevel = 'ok'

        for (const rIng of recipe.ingredients) {
          const ing = ingMap.get(rIng.ingredientId)
          if (!ing) continue

          const rule = resolveEffectiveScalingRule(rIng, ing)
          const mult = computeScaleMultiplier(peopleCount, rule, dish.scaleFactorOverride)
          const normalReq = roundQty(Math.max(0, rIng.quantity) * mult)
          const baseMin = rIng.minQuantity !== undefined ? Math.max(0, rIng.minQuantity) : rIng.quantity
          const minReq = roundQty(baseMin * mult)

          const stock = stockByIng[ing.id] ?? 0
          const prevCumMin = cumMin[ing.id] ?? 0
          const availableRemaining = roundQty(Math.max(0, stock - prevCumMin))

          cumNormal[ing.id] = roundQty((cumNormal[ing.id] ?? 0) + normalReq)
          cumMin[ing.id] = roundQty(prevCumMin + minReq)
          totalUsesOverProjection[ing.id] = (totalUsesOverProjection[ing.id] ?? 0) + 1

          if (inHorizon) {
            normalNeededHorizon[ing.id] = roundQty((normalNeededHorizon[ing.id] ?? 0) + normalReq)
            minNeededHorizon[ing.id] = roundQty((minNeededHorizon[ing.id] ?? 0) + minReq)
          }

          const expiryDate = expiryByIng[ing.id]
          if (expiryDate && dateStr <= expiryDate) {
            normalUsedBeforeExpiry[ing.id] = roundQty((normalUsedBeforeExpiry[ing.id] ?? 0) + normalReq)
          }

          if (cumNormal[ing.id] > stock && normalWallDay[ing.id] === null) {
            normalWallDay[ing.id] = dayOffset
          }

          let ingStatus: KitchenStatusLevel = 'ok'
          let shortfallMin = 0

          if (cumMin[ing.id] > stock && minReq > 0) {
            ingStatus = 'wall'
            shortfallMin = roundQty(minReq - Math.min(minReq, availableRemaining))
            if (minWallDay[ing.id] === null) {
              minWallDay[ing.id] = dayOffset
              wallFirstHit[ing.id] = {
                date: dateStr,
                dayOffset,
                slotId: slot.id,
                slotName: slot.name,
                recipeTitle: recipe.title,
                shortfallMin,
              }
            }
          } else if (cumNormal[ing.id] > stock && normalReq > 0) {
            ingStatus = 'tight'
          }

          if (ingStatus === 'wall') {
            dishStatus = 'wall'
            shortages.push({
              ingredientId: ing.id,
              ingredientName: ing.name,
              unit: ing.unit,
              minNeeded: minReq,
              availableForThisDish: availableRemaining,
              shortfallMin,
            })
          } else if (ingStatus === 'tight' && dishStatus === 'ok') {
            dishStatus = 'tight'
          }

          if (inHorizon) {
            dishIngEvals.push({
              ingredientId: ing.id,
              name: ing.name,
              unit: ing.unit,
              normalNeeded: normalReq,
              minNeeded: minReq,
              scaleMultiplier: mult,
              availableBefore: availableRemaining,
              status: ingStatus,
              shortfallMin,
            })
          }
        }

        if (inHorizon) {
          if (dishStatus === 'tight') tightDishesCount += 1
          if (dishStatus === 'wall' && shortages.length > 0) {
            wallWarnings.push({
              date: dateStr,
              dayOffset,
              slotId: slot.id,
              slotName: slot.name,
              recipeId: recipe.id,
              recipeTitle: recipe.title,
              peopleCount,
              shortages,
            })
          }
          dishEvaluations.push({
            date: dateStr,
            dayOffset,
            slotId: slot.id,
            slotName: slot.name,
            recipeId: recipe.id,
            recipeTitle: recipe.title,
            peopleCount,
            scaleFactorOverride: dish.scaleFactorOverride,
            status: dishStatus,
            ingredients: dishIngEvals,
          })
        }
      }
    }
  }

  const ingredientRunways: IngredientRunwaySummary[] = []
  const shoppingItems: ComputedShoppingItem[] = []
  const surplusAlerts: IngredientRunwaySummary[] = []

  for (const ing of input.ingredients) {
    const stock = stockByIng[ing.id] ?? 0
    const neededNormal = normalNeededHorizon[ing.id] ?? 0
    const neededMin = minNeededHorizon[ing.id] ?? 0
    const gapNormal = roundQty(Math.max(0, neededNormal - stock))
    const gapMin = roundQty(Math.max(0, neededMin - stock))
    const firstHit = wallFirstHit[ing.id]
    const hitInHorizon = firstHit !== null && firstHit.dayOffset < horizonDays

    const status: KitchenStatusLevel = hitInHorizon
      ? 'wall'
      : gapNormal > 0
      ? 'tight'
      : 'ok'

    const expiryDate = expiryByIng[ing.id]
    const daysUntilExpiry = expiryDate ? diffDaysIso(baseDate, expiryDate) : null
    const usedBeforeExpiry = normalUsedBeforeExpiry[ing.id] ?? 0
    const unplannedLeftover = expiryDate ? roundQty(Math.max(0, stock - usedBeforeExpiry)) : 0
    const surplusAlert =
      expiryDate && daysUntilExpiry !== null && daysUntilExpiry <= 7 && unplannedLeftover > 0
        ? {
            expiresAt: expiryDate,
            daysUntilExpiry,
            plannedUseBeforeExpiry: usedBeforeExpiry,
            unplannedLeftover,
          }
        : null

    const usedInPlan = (totalUsesOverProjection[ing.id] ?? 0) > 0
    const minDays = !usedInPlan
      ? 0
      : minWallDay[ing.id] !== null
      ? minWallDay[ing.id]!
      : runwayProjectionDays
    const normalDays = !usedInPlan
      ? 0
      : normalWallDay[ing.id] !== null
      ? normalWallDay[ing.id]!
      : runwayProjectionDays

    const summary: IngredientRunwaySummary = {
      ingredientId: ing.id,
      name: ing.name,
      category: ing.category,
      unit: ing.unit,
      stockQuantity: stock,
      lastWeighedAt: ing.lastWeighedAt,
      expiresAt: expiryDate,
      daysUntilExpiry,
      neededNormalHorizon: neededNormal,
      neededMinHorizon: neededMin,
      shortfallNormalHorizon: gapNormal,
      shortfallMinHorizon: gapMin,
      normalCoveredDays: Math.min(horizonDays, normalDays),
      minCoveredDays: Math.min(horizonDays, minDays),
      estimatedRunwayDays: !usedInPlan ? null : minDays,
      status,
      wallFirstHit: hitInHorizon ? firstHit : null,
      surplusAlert,
    }

    ingredientRunways.push(summary)
    if (surplusAlert) surplusAlerts.push(summary)

    if (gapNormal > 0) {
      const checkEntry = purchasedMap[ing.id]
      shoppingItems.push({
        key: ing.id,
        ingredientId: ing.id,
        name: ing.name,
        category: ing.category,
        unit: ing.unit,
        stockQuantity: stock,
        neededNormal,
        neededMin,
        toBuyNormal: gapNormal,
        toBuyMin: gapMin,
        priority: gapMin > 0 ? 'urgent' : 'top-up',
        checked: Boolean(checkEntry?.checked),
        boughtQty: checkEntry?.boughtQty,
      })
    }
  }

  shoppingItems.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority === 'urgent' ? -1 : 1
    return a.name.localeCompare(b.name)
  })

  return {
    baseDate,
    horizonDays,
    wallWarnings,
    tightDishesCount,
    dishEvaluations,
    ingredientRunways,
    shoppingItems,
    surplusAlerts,
  }
}
