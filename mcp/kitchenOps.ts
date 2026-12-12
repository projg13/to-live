import crypto from 'node:crypto'
import type {
  DaySlotDish,
  EatingSlot,
  Ingredient,
  IngredientScalingRule,
  Recipe,
  RecipeIngredient,
  RecipePrePrep,
} from '../src/types/menu.ts'
import { getSlotDishes } from '../src/types/menu.ts'
import {
  addDaysIso,
  analyzeKitchenPlan,
  computeScaleMultiplier,
  dateStrToMenuDayIndex,
  getSortedEatingSlots,
  resolveEffectiveScalingRule,
  resolveSlotForDayPlan,
  roundQty,
} from '../src/engine/kitchenEngine.ts'
import {
  MENU_DAY_NAMES,
  applyMarkMealCooked,
  applyShoppingRestock,
  applySlotMutation,
} from '../src/engine/kitchenStateOps.ts'
import type { DomainSlices } from './operations.ts'
import { getNowInTimezone } from './scheduleOps.ts'

function findIngredient(
  ingredients: Ingredient[],
  ref: { ingredientId?: string; ingredientName?: string }
): Ingredient | undefined {
  if (ref.ingredientId) {
    const byId = ingredients.find((i) => i.id === ref.ingredientId)
    if (byId) return byId
  }
  if (ref.ingredientName) {
    const q = ref.ingredientName.trim().toLowerCase()
    return (
      ingredients.find((i) => i.name.toLowerCase() === q) ??
      ingredients.find((i) => i.name.toLowerCase().includes(q))
    )
  }
  return undefined
}

function findRecipe(
  recipes: Recipe[],
  ref: { recipeId?: string; recipeTitle?: string }
): Recipe | undefined {
  if (ref.recipeId) {
    const byId = recipes.find((r) => r.id === ref.recipeId)
    if (byId) return byId
  }
  if (ref.recipeTitle) {
    const q = ref.recipeTitle.trim().toLowerCase()
    return (
      recipes.find((r) => r.title.toLowerCase() === q) ??
      recipes.find((r) => r.title.toLowerCase().includes(q))
    )
  }
  return undefined
}

function findSlot(
  slots: EatingSlot[],
  ref: { slotId?: string; slotName?: string }
): EatingSlot | undefined {
  if (ref.slotId) {
    const byId = slots.find((s) => s.id === ref.slotId)
    if (byId) return byId
  }
  if (ref.slotName) {
    const q = ref.slotName.trim().toLowerCase()
    return (
      slots.find((s) => s.name.toLowerCase() === q) ??
      slots.find((s) => s.name.toLowerCase().includes(q))
    )
  }
  return undefined
}

export function listEatingSlots(slices: DomainSlices) {
  return getSortedEatingSlots(slices.menu.state.eatingSlots)
}

export function manageEatingSlots(
  slices: DomainSlices,
  input: {
    action: 'upsert' | 'delete' | 'reorder'
    slotId?: string
    name?: string
    scheduledTime?: string
    icon?: string
    orderedSlotIds?: string[]
  }
) {
  const menu = slices.menu.state

  if (input.action === 'reorder') {
    if (!input.orderedSlotIds || input.orderedSlotIds.length === 0) {
      throw new Error('orderedSlotIds is required for reorder action')
    }
    const map = new Map(menu.eatingSlots.map((s) => [s.id, s]))
    const reordered: EatingSlot[] = []
    for (const id of input.orderedSlotIds) {
      const found = map.get(id)
      if (found) {
        reordered.push(found)
        map.delete(id)
      }
    }
    for (const leftover of map.values()) reordered.push(leftover)
    menu.eatingSlots = reordered
    return {
      eatingSlots: menu.eatingSlots,
      commitMessage: 'reorder eating slots',
    }
  }

  if (input.action === 'delete') {
    const target = findSlot(menu.eatingSlots, { slotId: input.slotId, slotName: input.name })
    if (!target) throw new Error(`Eating slot not found: "${input.slotId ?? input.name ?? ''}"`)
    if (menu.eatingSlots.length <= 1) {
      throw new Error('Cannot delete the last remaining eating slot')
    }
    menu.eatingSlots = menu.eatingSlots.filter((s) => s.id !== target.id)
    return {
      deletedSlotId: target.id,
      eatingSlots: getSortedEatingSlots(menu.eatingSlots),
      commitMessage: `delete eating slot "${target.name}"`,
    }
  }

  const existing = findSlot(menu.eatingSlots, { slotId: input.slotId, slotName: input.name })
  if (existing) {
    const updated: EatingSlot = {
      ...existing,
      ...(input.name ? { name: input.name.trim() } : {}),
      ...(input.scheduledTime !== undefined ? { scheduledTime: input.scheduledTime } : {}),
      ...(input.icon !== undefined ? { icon: input.icon } : {}),
    }
    menu.eatingSlots = menu.eatingSlots.map((s) => (s.id === existing.id ? updated : s))
    return {
      slot: updated,
      eatingSlots: getSortedEatingSlots(menu.eatingSlots),
      commitMessage: `update eating slot "${updated.name}"`,
    }
  }

  if (!input.name?.trim()) {
    throw new Error('name is required when creating a new eating slot')
  }
  const slug =
    input.slotId?.trim() ||
    input.name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '') ||
    `slot_${crypto.randomUUID().slice(0, 6)}`

  const created: EatingSlot = {
    id: slug,
    name: input.name.trim(),
    ...(input.scheduledTime ? { scheduledTime: input.scheduledTime } : {}),
    ...(input.icon ? { icon: input.icon } : {}),
  }
  menu.eatingSlots = [...menu.eatingSlots, created]
  return {
    slot: created,
    eatingSlots: getSortedEatingSlots(menu.eatingSlots),
    commitMessage: `create eating slot "${created.name}"`,
  }
}

export function listIngredients(
  slices: DomainSlices,
  filter: { search?: string; category?: string } = {}
) {
  let items = slices.menu.state.ingredients
  if (filter.category?.trim()) {
    const cat = filter.category.trim().toLowerCase()
    items = items.filter((i) => i.category.toLowerCase().includes(cat))
  }
  if (filter.search?.trim()) {
    const q = filter.search.trim().toLowerCase()
    items = items.filter(
      (i) => i.name.toLowerCase().includes(q) || (i.notes ?? '').toLowerCase().includes(q)
    )
  }
  return items.map((i) => ({
    ...i,
    stockQuantity: i.stockQuantity ?? 0,
    effectiveDefaultScaling: resolveEffectiveScalingRule({}, i),
  }))
}

export function upsertIngredient(
  slices: DomainSlices,
  input: {
    ingredientId?: string
    name?: string
    category?: string
    unit?: string
    stockQuantity?: number
    shelfLifeDays?: number | null
    expiresAt?: string | null
    defaultScaling?: IngredientScalingRule | null
    notes?: string | null
  }
) {
  const menu = slices.menu.state
  const existing = findIngredient(menu.ingredients, {
    ingredientId: input.ingredientId,
    ingredientName: input.ingredientId ? undefined : input.name,
  })

  if (existing) {
    const next: Ingredient = {
      ...existing,
      ...(input.name?.trim() ? { name: input.name.trim() } : {}),
      ...(input.category?.trim() ? { category: input.category.trim() } : {}),
      ...(input.unit?.trim() ? { unit: input.unit.trim() } : {}),
      ...(input.stockQuantity !== undefined
        ? {
            stockQuantity: Math.max(0, roundQty(input.stockQuantity)),
            lastWeighedAt: new Date().toISOString(),
          }
        : {}),
      ...(input.shelfLifeDays === null
        ? { shelfLifeDays: undefined }
        : input.shelfLifeDays !== undefined
        ? { shelfLifeDays: input.shelfLifeDays }
        : {}),
      ...(input.expiresAt === null
        ? { expiresAt: undefined }
        : input.expiresAt !== undefined
        ? { expiresAt: input.expiresAt || undefined }
        : {}),
      ...(input.defaultScaling === null
        ? { defaultScaling: undefined }
        : input.defaultScaling !== undefined
        ? { defaultScaling: input.defaultScaling }
        : {}),
      ...(input.notes === null
        ? { notes: undefined }
        : input.notes !== undefined
        ? { notes: input.notes || undefined }
        : {}),
    }
    menu.ingredients = menu.ingredients.map((i) => (i.id === existing.id ? next : i))
    return {
      ingredient: next,
      commitMessage: `update ingredient "${next.name}"`,
    }
  }

  if (!input.name?.trim()) {
    throw new Error('name is required when creating a new ingredient')
  }
  const created: Ingredient = {
    id: crypto.randomUUID(),
    name: input.name.trim(),
    category: input.category?.trim() || 'Produce',
    unit: input.unit?.trim() || 'g',
    stockQuantity: input.stockQuantity !== undefined ? Math.max(0, roundQty(input.stockQuantity)) : 0,
    ...(input.stockQuantity !== undefined ? { lastWeighedAt: new Date().toISOString() } : {}),
    ...(input.shelfLifeDays !== undefined && input.shelfLifeDays !== null
      ? { shelfLifeDays: input.shelfLifeDays }
      : {}),
    ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
    ...(input.defaultScaling ? { defaultScaling: input.defaultScaling } : {}),
    ...(input.notes ? { notes: input.notes } : {}),
  }
  menu.ingredients = [...menu.ingredients, created]
  return {
    ingredient: created,
    commitMessage: `create ingredient "${created.name}"`,
  }
}

export function deleteIngredient(
  slices: DomainSlices,
  input: { ingredientId?: string; ingredientName?: string; cascade?: boolean }
) {
  const menu = slices.menu.state
  const existing = findIngredient(menu.ingredients, input)
  if (!existing) {
    throw new Error(`Ingredient not found: "${input.ingredientId ?? input.ingredientName ?? ''}"`)
  }
  menu.ingredients = menu.ingredients.filter((i) => i.id !== existing.id)
  if (input.cascade ?? true) {
    menu.recipes = menu.recipes.map((r) => ({
      ...r,
      ingredients: r.ingredients.filter((ri) => ri.ingredientId !== existing.id),
    }))
  }
  return {
    deletedIngredientId: existing.id,
    name: existing.name,
    commitMessage: `delete ingredient "${existing.name}"`,
  }
}

export function updatePantryStock(
  slices: DomainSlices,
  input: {
    updates: Array<{
      ingredientId?: string
      ingredientName?: string
      stockQuantity?: number
      delta?: number
      expiresAt?: string | null
      shelfLifeDays?: number | null
    }>
  }
) {
  if (!input.updates || input.updates.length === 0) {
    throw new Error('Provide at least one stock update')
  }
  const menu = slices.menu.state
  const nowIso = new Date().toISOString()
  const updatedResults: Array<{
    ingredientId: string
    name: string
    unit: string
    previousStock: number
    newStock: number
  }> = []

  for (const upd of input.updates) {
    const ing = findIngredient(menu.ingredients, upd)
    if (!ing) {
      throw new Error(`Ingredient not found: "${upd.ingredientId ?? upd.ingredientName ?? ''}"`)
    }
    const prev = Math.max(0, ing.stockQuantity ?? 0)
    const nextQty =
      upd.stockQuantity !== undefined
        ? Math.max(0, roundQty(upd.stockQuantity))
        : upd.delta !== undefined
        ? Math.max(0, roundQty(prev + upd.delta))
        : prev

    const nextIng: Ingredient = {
      ...ing,
      stockQuantity: nextQty,
      lastWeighedAt: nowIso,
      ...(upd.expiresAt === null
        ? { expiresAt: undefined }
        : upd.expiresAt !== undefined
        ? { expiresAt: upd.expiresAt || undefined }
        : {}),
      ...(upd.shelfLifeDays === null
        ? { shelfLifeDays: undefined }
        : upd.shelfLifeDays !== undefined
        ? { shelfLifeDays: upd.shelfLifeDays }
        : {}),
    }
    menu.ingredients = menu.ingredients.map((i) => (i.id === ing.id ? nextIng : i))
    updatedResults.push({
      ingredientId: ing.id,
      name: ing.name,
      unit: ing.unit,
      previousStock: prev,
      newStock: nextQty,
    })
  }

  return {
    updated: updatedResults,
    commitMessage: `weigh/update pantry stock (${updatedResults.map((u) => `${u.name}=${u.newStock}${u.unit}`).join(', ')})`,
  }
}

export function listRecipes(
  slices: DomainSlices,
  filter: { mealGroup?: string; search?: string } = {}
) {
  const ingMap = new Map(slices.menu.state.ingredients.map((i) => [i.id, i]))
  let list = slices.menu.state.recipes
  if (filter.mealGroup?.trim()) {
    const mg = filter.mealGroup.trim().toLowerCase()
    list = list.filter((r) => r.mealGroup.toLowerCase() === mg)
  }
  if (filter.search?.trim()) {
    const q = filter.search.trim().toLowerCase()
    list = list.filter((r) => r.title.toLowerCase().includes(q))
  }
  return list.map((r) => ({
    ...r,
    ingredients: r.ingredients.map((ri) => {
      const ing = ingMap.get(ri.ingredientId)
      return {
        ...ri,
        ingredientName: ing?.name ?? 'Unknown',
        unit: ing?.unit ?? '',
        minQuantity: ri.minQuantity ?? ri.quantity,
        effectiveScaling: resolveEffectiveScalingRule(ri, ing),
      }
    }),
  }))
}

export function upsertRecipe(
  slices: DomainSlices,
  input: {
    recipeId?: string
    title?: string
    mealGroup?: string
    prepTimeMinutes?: number | null
    calories?: number | null
    notes?: string | null
    ingredients?: Array<{
      ingredientId?: string
      ingredientName?: string
      quantity: number
      minQuantity?: number
      scaling?: IngredientScalingRule
    }>
    prePrepItems?: RecipePrePrep[]
  }
) {
  const menu = slices.menu.state
  const existing = findRecipe(menu.recipes, {
    recipeId: input.recipeId,
    recipeTitle: input.recipeId ? undefined : input.title,
  })

  const resolveRecipeIngs = (rows: NonNullable<typeof input.ingredients>): RecipeIngredient[] =>
    rows.map((row) => {
      const ing = findIngredient(menu.ingredients, {
        ingredientId: row.ingredientId,
        ingredientName: row.ingredientName,
      })
      if (!ing) {
        throw new Error(
          `Ingredient not found for recipe row: "${row.ingredientId ?? row.ingredientName ?? ''}"`
        )
      }
      if (row.quantity <= 0) {
        throw new Error(`Ingredient "${ing.name}" normal quantity must be > 0`)
      }
      return {
        ingredientId: ing.id,
        quantity: roundQty(row.quantity),
        ...(row.minQuantity !== undefined ? { minQuantity: Math.max(0, roundQty(row.minQuantity)) } : {}),
        ...(row.scaling ? { scaling: row.scaling } : {}),
      }
    })

  if (existing) {
    const next: Recipe = {
      ...existing,
      ...(input.title?.trim() ? { title: input.title.trim() } : {}),
      ...(input.mealGroup?.trim() ? { mealGroup: input.mealGroup.trim() } : {}),
      ...(input.prepTimeMinutes === null
        ? { prepTimeMinutes: undefined }
        : input.prepTimeMinutes !== undefined
        ? { prepTimeMinutes: input.prepTimeMinutes }
        : {}),
      ...(input.calories === null
        ? { calories: undefined }
        : input.calories !== undefined
        ? { calories: input.calories }
        : {}),
      ...(input.notes === null
        ? { notes: undefined }
        : input.notes !== undefined
        ? { notes: input.notes || undefined }
        : {}),
      ...(input.ingredients !== undefined
        ? { ingredients: resolveRecipeIngs(input.ingredients) }
        : {}),
      ...(input.prePrepItems !== undefined ? { prePrepItems: input.prePrepItems } : {}),
    }
    menu.recipes = menu.recipes.map((r) => (r.id === existing.id ? next : r))
    return {
      recipe: next,
      commitMessage: `update recipe "${next.title}"`,
    }
  }

  if (!input.title?.trim()) {
    throw new Error('title is required when creating a new recipe')
  }
  const defaultGroup = menu.eatingSlots[0]?.id ?? 'lunch'
  const created: Recipe = {
    id: crypto.randomUUID(),
    title: input.title.trim(),
    mealGroup: input.mealGroup?.trim() || defaultGroup,
    ingredients: input.ingredients ? resolveRecipeIngs(input.ingredients) : [],
    prePrepItems: input.prePrepItems ?? [],
    ...(input.prepTimeMinutes !== undefined && input.prepTimeMinutes !== null
      ? { prepTimeMinutes: input.prepTimeMinutes }
      : {}),
    ...(input.calories !== undefined && input.calories !== null ? { calories: input.calories } : {}),
    ...(input.notes ? { notes: input.notes } : {}),
  }
  menu.recipes = [...menu.recipes, created]
  return {
    recipe: created,
    commitMessage: `create recipe "${created.title}"`,
  }
}

export function deleteRecipe(
  slices: DomainSlices,
  input: { recipeId?: string; recipeTitle?: string }
) {
  const menu = slices.menu.state
  const existing = findRecipe(menu.recipes, input)
  if (!existing) {
    throw new Error(`Recipe not found: "${input.recipeId ?? input.recipeTitle ?? ''}"`)
  }
  menu.recipes = menu.recipes.filter((r) => r.id !== existing.id)

  for (const dp of Object.values(menu.weekPlan)) {
    for (const slot of Object.values(dp.slots ?? {})) {
      if (slot.recipeIds) slot.recipeIds = slot.recipeIds.filter((id) => id !== existing.id)
      if (slot.dishes) slot.dishes = slot.dishes.filter((d) => d.recipeId !== existing.id)
      if (slot.recipeId === existing.id) slot.recipeId = slot.recipeIds?.[0]
    }
  }
  for (const dp of Object.values(menu.dateOverrides)) {
    for (const slot of Object.values(dp.slots ?? {})) {
      if (slot.recipeIds) slot.recipeIds = slot.recipeIds.filter((id) => id !== existing.id)
      if (slot.dishes) slot.dishes = slot.dishes.filter((d) => d.recipeId !== existing.id)
      if (slot.recipeId === existing.id) slot.recipeId = slot.recipeIds?.[0]
    }
  }

  return {
    deletedRecipeId: existing.id,
    title: existing.title,
    commitMessage: `delete recipe "${existing.title}"`,
  }
}

export function getMenuPlan(
  slices: DomainSlices,
  input: {
    date?: string
    dayIndex?: number
    daysCount?: number
    timezone?: string
  } = {}
) {
  const menu = slices.menu.state
  const sortedSlots = getSortedEatingSlots(menu.eatingSlots)
  const ingMap = new Map(menu.ingredients.map((i) => [i.id, i]))
  const recipeMap = new Map(menu.recipes.map((r) => [r.id, r]))
  const baseDate = input.date?.trim() || getNowInTimezone(input.timezone).dateStr
  const count = Math.min(14, Math.max(1, input.daysCount ?? 1))

  const buildDayView = (dateStr: string | null, weekdayIdx: number) => {
    const dayPlan =
      (dateStr ? menu.dateOverrides[dateStr] : undefined) ?? menu.weekPlan[weekdayIdx]
    const isDateOverride = Boolean(dateStr && menu.dateOverrides[dateStr])

    return {
      ...(dateStr ? { date: dateStr } : {}),
      dayIndex: weekdayIdx,
      dayName: MENU_DAY_NAMES[weekdayIdx] ?? `Day ${weekdayIdx + 1}`,
      isDateOverride,
      slots: sortedSlots.map((slot) => {
        const slotData = resolveSlotForDayPlan(dayPlan, slot.id)
        const dishes = getSlotDishes(slotData)
        return {
          slotId: slot.id,
          slotName: slot.name,
          scheduledTime: slot.scheduledTime ?? null,
          peopleCount: slotData?.peopleCount ?? 1,
          scaleFactorOverride: slotData?.scaleFactorOverride ?? null,
          dishes: dishes.map((d) => {
            const recipe = recipeMap.get(d.recipeId)
            const p = d.peopleCount ?? slotData?.peopleCount ?? 1
            return {
              recipeId: d.recipeId,
              title: recipe?.title ?? 'Unknown Recipe',
              peopleCount: p,
              scaleFactorOverride: d.scaleFactorOverride ?? null,
              scaledIngredients: (recipe?.ingredients ?? []).map((ri) => {
                const ing = ingMap.get(ri.ingredientId)
                const rule = resolveEffectiveScalingRule(ri, ing)
                const mult = computeScaleMultiplier(p, rule, d.scaleFactorOverride)
                return {
                  ingredientId: ri.ingredientId,
                  name: ing?.name ?? 'Unknown',
                  unit: ing?.unit ?? '',
                  normalQty: roundQty(ri.quantity * mult),
                  minQty: roundQty((ri.minQuantity ?? ri.quantity) * mult),
                  scaleMultiplier: mult,
                  stockAvailable: ing?.stockQuantity ?? 0,
                }
              }),
            }
          }),
        }
      }),
    }
  }

  if (input.dayIndex !== undefined && !input.date) {
    return {
      mode: 'weekday-template',
      days: [buildDayView(null, input.dayIndex)],
    }
  }

  const days = []
  for (let i = 0; i < count; i++) {
    const dateStr = addDaysIso(baseDate, i)
    days.push(buildDayView(dateStr, dateStrToMenuDayIndex(dateStr)))
  }
  return {
    mode: 'calendar-horizon',
    baseDate,
    days,
  }
}

export function setMealSlot(
  slices: DomainSlices,
  input: {
    slotId?: string
    slotName?: string
    date?: string
    dayIndex?: number
    action?: 'add' | 'remove' | 'replace' | 'update_scaling' | 'clear_date_override'
    recipeIds?: string[]
    recipeTitles?: string[]
    peopleCount?: number
    scaleFactorOverride?: number | null
  }
) {
  const menu = slices.menu.state

  if (input.action === 'clear_date_override') {
    if (!input.date) throw new Error('date is required for clear_date_override')
    const { [input.date]: _drop, ...rest } = menu.dateOverrides
    menu.dateOverrides = rest
    return {
      clearedDate: input.date,
      commitMessage: `clear date menu override for ${input.date}`,
    }
  }

  const slot = findSlot(menu.eatingSlots, { slotId: input.slotId, slotName: input.slotName })
  if (!slot) throw new Error(`Eating slot not found: "${input.slotId ?? input.slotName ?? ''}"`)

  const target = input.date ? { date: input.date } : { dayIndex: input.dayIndex ?? 0 }
  const resolveRequestedRecipeIds = (): string[] => {
    const resolved: string[] = []
    for (const rid of input.recipeIds ?? []) {
      const r = findRecipe(menu.recipes, { recipeId: rid })
      if (!r) throw new Error(`Recipe not found: "${rid}"`)
      resolved.push(r.id)
    }
    for (const title of input.recipeTitles ?? []) {
      const r = findRecipe(menu.recipes, { recipeTitle: title })
      if (!r) throw new Error(`Recipe not found: "${title}"`)
      if (!resolved.includes(r.id)) resolved.push(r.id)
    }
    return resolved
  }

  const mode = input.action ?? 'replace'
  const requestedIds = mode === 'update_scaling' ? [] : resolveRequestedRecipeIds()

  const mutated = applySlotMutation(menu, target, slot.id, (cur) => {
    const nextPeople =
      input.peopleCount !== undefined ? Math.max(0.25, input.peopleCount) : cur.peopleCount
    const nextScale =
      input.scaleFactorOverride !== undefined ? input.scaleFactorOverride : cur.scaleFactorOverride

    let nextDishes: DaySlotDish[]
    if (mode === 'add') {
      nextDishes = [...cur.dishes]
      for (const rid of requestedIds) {
        if (!nextDishes.some((d) => d.recipeId === rid)) {
          nextDishes.push({
            recipeId: rid,
            peopleCount: nextPeople,
            ...(nextScale !== null && nextScale !== undefined
              ? { scaleFactorOverride: nextScale }
              : {}),
          })
        }
      }
    } else if (mode === 'remove') {
      const dropSet = new Set(requestedIds)
      nextDishes = cur.dishes.filter((d) => !dropSet.has(d.recipeId))
    } else if (mode === 'update_scaling') {
      nextDishes = cur.dishes.map((d) => ({
        ...d,
        peopleCount: nextPeople,
        ...(input.scaleFactorOverride === null
          ? { scaleFactorOverride: undefined }
          : input.scaleFactorOverride !== undefined
          ? { scaleFactorOverride: input.scaleFactorOverride }
          : {}),
      }))
    } else {
      nextDishes = requestedIds.map((rid) => ({
        recipeId: rid,
        peopleCount: nextPeople,
        ...(nextScale !== null && nextScale !== undefined
          ? { scaleFactorOverride: nextScale }
          : {}),
      }))
    }

    return {
      ...cur,
      peopleCount: nextPeople,
      scaleFactorOverride: nextScale,
      dishes: nextDishes,
    }
  })

  menu.weekPlan = mutated.weekPlan
  menu.dateOverrides = mutated.dateOverrides

  const dayLabel = input.date ?? MENU_DAY_NAMES[input.dayIndex ?? 0] ?? 'day'
  return {
    target: dayLabel,
    slotId: slot.id,
    slotName: slot.name,
    commitMessage: `update meal slot "${slot.name}" on ${dayLabel}`,
  }
}

export function markMealCooked(
  slices: DomainSlices,
  input: {
    slotId?: string
    slotName?: string
    date?: string
    peopleCountOverride?: number
    usedOverrides?: Array<{ ingredientId?: string; ingredientName?: string; quantityUsed: number }>
    timezone?: string
  }
) {
  const menu = slices.menu.state
  const slot = findSlot(menu.eatingSlots, { slotId: input.slotId, slotName: input.slotName })
  if (!slot) throw new Error(`Eating slot not found: "${input.slotId ?? input.slotName ?? ''}"`)

  const dateStr = input.date?.trim() || getNowInTimezone(input.timezone).dateStr
  let overridesMap: Record<string, number> | undefined
  if (input.usedOverrides && input.usedOverrides.length > 0) {
    overridesMap = {}
    for (const item of input.usedOverrides) {
      const ing = findIngredient(menu.ingredients, item)
      if (!ing) {
        throw new Error(`Ingredient not found: "${item.ingredientId ?? item.ingredientName ?? ''}"`)
      }
      overridesMap[ing.id] = item.quantityUsed
    }
  }

  const result = applyMarkMealCooked(menu, {
    date: dateStr,
    slotId: slot.id,
    peopleCountOverride: input.peopleCountOverride,
    usedOverrides: overridesMap,
  })

  menu.ingredients = result.ingredients
  menu.cookedLogs = result.cookedLogs

  return {
    date: dateStr,
    slotId: slot.id,
    slotName: slot.name,
    deducted: result.deducted,
    commitMessage: `mark "${slot.name}" cooked on ${dateStr} and deduct pantry stock`,
  }
}

export function getKitchenOverview(
  slices: DomainSlices,
  input: { horizonDays?: number; baseDate?: string; timezone?: string } = {}
) {
  const menu = slices.menu.state
  const baseDate = input.baseDate?.trim() || getNowInTimezone(input.timezone).dateStr
  const analysis = analyzeKitchenPlan({
    ingredients: menu.ingredients,
    prePrepItems: menu.prePrepItems,
    recipes: menu.recipes,
    eatingSlots: menu.eatingSlots,
    weekPlan: menu.weekPlan,
    dateOverrides: menu.dateOverrides,
    shoppingList: menu.shoppingList,
    cookedLogs: menu.cookedLogs,
    baseDate,
    horizonDays: input.horizonDays,
  })

  return {
    ...analysis,
    manualShoppingItems: menu.shoppingList.manualItems,
  }
}

export function manageShoppingList(
  slices: DomainSlices,
  input: {
    action: 'set_horizon' | 'toggle_item' | 'add_manual' | 'remove_manual' | 'apply_purchased'
    horizonDays?: number
    ingredientId?: string
    ingredientName?: string
    checked?: boolean
    boughtQty?: number
    manualItemId?: string
    name?: string
    quantity?: number
    unit?: string
    timezone?: string
  }
) {
  const menu = slices.menu.state
  const sl = menu.shoppingList

  if (input.action === 'set_horizon') {
    if (!input.horizonDays || input.horizonDays < 1) {
      throw new Error('horizonDays >= 1 is required')
    }
    sl.horizonDays = Math.min(30, Math.round(input.horizonDays))
    return {
      horizonDays: sl.horizonDays,
      commitMessage: `set shopping list horizon to ${sl.horizonDays} days`,
    }
  }

  if (input.action === 'toggle_item') {
    const ing = findIngredient(menu.ingredients, input)
    if (!ing) {
      throw new Error(`Ingredient not found: "${input.ingredientId ?? input.ingredientName ?? ''}"`)
    }
    const prev = sl.purchasedMap[ing.id]
    const nextChecked = input.checked !== undefined ? input.checked : !prev?.checked
    if (!nextChecked && input.boughtQty === undefined) {
      delete sl.purchasedMap[ing.id]
    } else {
      sl.purchasedMap[ing.id] = {
        checked: nextChecked,
        ...(input.boughtQty !== undefined
          ? { boughtQty: input.boughtQty }
          : prev?.boughtQty !== undefined
          ? { boughtQty: prev.boughtQty }
          : {}),
      }
    }
    return {
      ingredientId: ing.id,
      name: ing.name,
      checked: nextChecked,
      boughtQty: input.boughtQty ?? prev?.boughtQty ?? null,
      commitMessage: `mark shopping item "${ing.name}" ${nextChecked ? 'checked' : 'unchecked'}`,
    }
  }

  if (input.action === 'add_manual') {
    if (!input.name?.trim()) throw new Error('name is required for manual shopping item')
    const matchedIng = input.ingredientId
      ? findIngredient(menu.ingredients, { ingredientId: input.ingredientId })
      : undefined
    const item = {
      id: crypto.randomUUID(),
      name: input.name.trim(),
      quantity: input.quantity && input.quantity > 0 ? roundQty(input.quantity) : 1,
      unit: input.unit?.trim() || matchedIng?.unit || 'pcs',
      checked: false,
      ...(matchedIng ? { ingredientId: matchedIng.id } : {}),
    }
    sl.manualItems = [...sl.manualItems, item]
    return {
      manualItem: item,
      commitMessage: `add manual shopping item "${item.name}"`,
    }
  }

  if (input.action === 'remove_manual') {
    if (!input.manualItemId) throw new Error('manualItemId is required')
    const before = sl.manualItems.length
    sl.manualItems = sl.manualItems.filter((m) => m.id !== input.manualItemId)
    if (sl.manualItems.length === before) {
      throw new Error(`Manual shopping item not found: "${input.manualItemId}"`)
    }
    return {
      removedManualItemId: input.manualItemId,
      commitMessage: `remove manual shopping item ${input.manualItemId}`,
    }
  }

  const baseDate = getNowInTimezone(input.timezone).dateStr
  const restock = applyShoppingRestock(menu, baseDate)
  menu.ingredients = restock.ingredients
  menu.shoppingList = restock.shoppingList
  return {
    restocked: restock.restocked,
    commitMessage: `apply ${restock.restocked.length} purchased shopping items to inventory`,
  }
}
