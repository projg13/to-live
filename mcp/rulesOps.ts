import crypto from 'node:crypto'
import type { Rule, RuleCategory, RuleMistakeEvent } from '../src/types/rules.ts'
import {
  buildMasterRuleList,
  buildRuleTree,
  flattenCategoryOptions,
  getCategoryPath,
  getDescendantCategoryIds,
  normalizeCategoryPathParts,
  resolveCategoryDelete,
  wouldCreateCategoryCycle,
  type RuleCategoryDeleteMode,
} from '../src/engine/rulesTree.ts'
import type { DomainSlices } from './operations.ts'

function findCategoryByRef(
  categories: RuleCategory[],
  ref: { categoryId?: string; categoryPath?: string; categoryName?: string }
): RuleCategory | undefined {
  if (ref.categoryId) {
    const exact = categories.find((c) => c.id === ref.categoryId)
    if (exact) return exact
  }
  if (ref.categoryPath) {
    const targetParts = normalizeCategoryPathParts(ref.categoryPath).map((p) => p.toLowerCase())
    if (targetParts.length > 0) {
      const targetStr = targetParts.join(' > ')
      const options = flattenCategoryOptions(categories)
      const byExactPath = options.find((o) => o.path.toLowerCase() === targetStr)
      if (byExactPath) return categories.find((c) => c.id === byExactPath.id)
    }
  }
  if (ref.categoryName) {
    const q = ref.categoryName.trim().toLowerCase()
    return (
      categories.find((c) => c.name.toLowerCase() === q) ??
      categories.find((c) => c.name.toLowerCase().includes(q))
    )
  }
  return undefined
}

function ensureCategoryPath(
  categories: RuleCategory[],
  rawPath: string
): { categories: RuleCategory[]; category: RuleCategory; createdCount: number } {
  const parts = normalizeCategoryPathParts(rawPath)
  if (parts.length === 0) {
    throw new Error(`Invalid empty categoryPath "${rawPath}"`)
  }

  let next = categories
  let parentId: string | null = null
  let createdCount = 0
  let current: RuleCategory | undefined

  for (const part of parts) {
    const existing = next.find(
      (c) => c.parentId === parentId && c.name.toLowerCase() === part.toLowerCase()
    )
    if (existing) {
      current = existing
      parentId = existing.id
    } else {
      const siblingCount = next.filter((c) => c.parentId === parentId).length
      const created: RuleCategory = {
        id: `rcat-${crypto.randomUUID().slice(0, 8)}`,
        name: part,
        parentId,
        order: siblingCount,
      }
      next = [...next, created]
      current = created
      parentId = created.id
      createdCount++
    }
  }

  return { categories: next, category: current!, createdCount }
}

function findRuleByRef(
  rules: Rule[],
  ref: { ruleId?: string; title?: string }
): Rule | undefined {
  if (ref.ruleId) {
    const exact = rules.find((r) => r.id === ref.ruleId)
    if (exact) return exact
  }
  if (ref.title) {
    const q = ref.title.trim().toLowerCase()
    return (
      rules.find((r) => r.title.toLowerCase() === q) ??
      rules.find((r) => r.title.toLowerCase().includes(q))
    )
  }
  return undefined
}

function resolveCategoryTarget(
  slices: DomainSlices,
  input: {
    categoryId?: string | null
    categoryPath?: string | null
    categoryName?: string | null
    createCategoryIfMissing?: boolean
  }
): { categoryId: string | null | undefined; createdCategories: number } {
  if (
    input.categoryId === undefined &&
    input.categoryPath === undefined &&
    input.categoryName === undefined
  ) {
    return { categoryId: undefined, createdCategories: 0 }
  }
  if (input.categoryId === null || input.categoryPath === null || input.categoryName === null) {
    return { categoryId: null, createdCategories: 0 }
  }
  if (input.categoryId === '' || input.categoryPath === '' || input.categoryName === '') {
    return { categoryId: null, createdCategories: 0 }
  }

  const found = findCategoryByRef(slices.rules.state.categories, {
    categoryId: input.categoryId,
    categoryPath: input.categoryPath,
    categoryName: input.categoryName,
  })
  if (found) {
    return { categoryId: found.id, createdCategories: 0 }
  }

  if (input.createCategoryIfMissing && (input.categoryPath || input.categoryName)) {
    const ensured = ensureCategoryPath(
      slices.rules.state.categories,
      input.categoryPath ?? input.categoryName!
    )
    slices.rules.state.categories = ensured.categories
    return { categoryId: ensured.category.id, createdCategories: ensured.createdCount }
  }

  const available = flattenCategoryOptions(slices.rules.state.categories)
    .map((o) => `${o.id} (${o.path})`)
    .join(', ')
  throw new Error(
    `Rule category not found: "${input.categoryId ?? input.categoryPath ?? input.categoryName ?? ''}".${available ? ` Available: ${available}` : ''}`
  )
}

export function listRules(
  slices: DomainSlices,
  input: {
    search?: string
    categoryId?: string
    categoryPath?: string
    uncategorizedOnly?: boolean
    includeDescendants?: boolean
    internalized?: boolean
    view?: 'both' | 'tree' | 'master'
  } = {}
) {
  const { categories, rules } = slices.rules.state
  const q = input.search?.trim().toLowerCase()
  const includeDescendants = input.includeDescendants !== false
  const view = input.view ?? 'both'

  let allowedCategoryIds: Set<string> | null = null
  if (input.categoryId || input.categoryPath) {
    const matched = findCategoryByRef(categories, {
      categoryId: input.categoryId,
      categoryPath: input.categoryPath,
    })
    if (!matched) {
      throw new Error(
        `Rule category not found: "${input.categoryId ?? input.categoryPath ?? ''}"`
      )
    }
    allowedCategoryIds = includeDescendants
      ? getDescendantCategoryIds(categories, matched.id)
      : new Set([matched.id])
  }

  const filteredRules = rules.filter((r) => {
    if (input.internalized !== undefined && r.internalized !== input.internalized) return false
    if (input.uncategorizedOnly && r.categoryId !== null) return false
    if (allowedCategoryIds && (r.categoryId === null || !allowedCategoryIds.has(r.categoryId))) {
      return false
    }
    if (q) {
      const catPath = getCategoryPath(categories, r.categoryId).toLowerCase()
      const eventNotes = (r.mistakeEvents ?? []).map((e) => e.note ?? '').join(' ')
      const hay = `${r.title} ${r.description ?? ''} ${r.mistake ?? ''} ${r.learning ?? ''} ${r.realization ?? ''} ${eventNotes} ${catPath}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })

  const fullTree = buildRuleTree(categories, filteredRules)
  const masterList = buildMasterRuleList(categories, filteredRules)
  const categoryOptions = flattenCategoryOptions(categories)

  const totalMistakeRepeats = filteredRules.reduce(
    (sum, r) => sum + (r.mistakeCount ?? r.mistakeEvents?.length ?? 0),
    0
  )

  return {
    stats: { ...fullTree.stats, totalMistakeRepeats },
    categories: categoryOptions,
    ...(view === 'both' || view === 'tree'
      ? { tree: fullTree.tree, uncategorizedRules: fullTree.uncategorizedRules }
      : {}),
    ...(view === 'both' || view === 'master' ? { masterList } : {}),
  }
}

export function manageRuleCategory(
  slices: DomainSlices,
  input: {
    action: 'upsert' | 'delete'
    categoryId?: string
    name?: string
    categoryPath?: string
    parentId?: string | null
    parentPath?: string | null
    description?: string | null
    order?: number
    mode?: RuleCategoryDeleteMode
  }
) {
  const store = slices.rules.state

  if (input.action === 'delete') {
    const existing = findCategoryByRef(store.categories, {
      categoryId: input.categoryId,
      categoryPath: input.categoryPath,
      categoryName: input.name,
    })
    if (!existing) {
      throw new Error(
        `Rule category not found: "${input.categoryId ?? input.categoryPath ?? input.name ?? ''}"`
      )
    }
    const mode: RuleCategoryDeleteMode = input.mode ?? 'promote'
    const result = resolveCategoryDelete(store.categories, store.rules, existing.id, mode)
    store.categories = result.categories
    store.rules = result.rules
    return {
      deletedCategoryId: existing.id,
      name: existing.name,
      mode,
      removedCategoryIds: result.removedCategoryIds,
      removedRuleIds: result.removedRuleIds,
      commitMessage: `delete rule category "${existing.name}" (${mode})`,
    }
  }

  // Resolve parent category when provided
  let resolvedParentId: string | null | undefined
  if (input.parentId !== undefined || input.parentPath !== undefined) {
    if (input.parentId === null || input.parentPath === null || input.parentId === '' || input.parentPath === '') {
      resolvedParentId = null
    } else if (input.parentId) {
      const parent = store.categories.find((c) => c.id === input.parentId)
      if (!parent) throw new Error(`Parent rule category not found: "${input.parentId}"`)
      resolvedParentId = parent.id
    } else if (input.parentPath) {
      const ensured = ensureCategoryPath(store.categories, input.parentPath)
      store.categories = ensured.categories
      resolvedParentId = ensured.category.id
    }
  }

  const existing = input.categoryId
    ? store.categories.find((c) => c.id === input.categoryId)
    : undefined

  if (existing) {
    const nextParentId = resolvedParentId !== undefined ? resolvedParentId : existing.parentId
    if (wouldCreateCategoryCycle(store.categories, existing.id, nextParentId)) {
      throw new Error(
        `Cannot move category "${existing.name}" under itself or one of its descendants`
      )
    }
    const next: RuleCategory = {
      ...existing,
      parentId: nextParentId,
    }
    if (input.name !== undefined) {
      const trimmed = input.name.trim()
      if (!trimmed) throw new Error('Category name cannot be empty')
      next.name = trimmed
    }
    if (input.description === null) delete next.description
    else if (input.description !== undefined) {
      const trimmed = input.description.trim()
      if (trimmed) next.description = trimmed
      else delete next.description
    }
    if (input.order !== undefined) next.order = input.order

    store.categories = store.categories.map((c) => (c.id === existing.id ? next : c))
    return {
      category: { ...next, path: getCategoryPath(store.categories, next.id) },
      created: false,
      commitMessage: `update rule category "${next.name}"`,
    }
  }

  // Create via full categoryPath if supplied without explicit name
  if (input.categoryPath && !input.name) {
    const ensured = ensureCategoryPath(store.categories, input.categoryPath)
    store.categories = ensured.categories
    let cat = ensured.category
    if (input.description || input.order !== undefined) {
      cat = {
        ...cat,
        ...(input.description?.trim() ? { description: input.description.trim() } : {}),
        ...(input.order !== undefined ? { order: input.order } : {}),
      }
      store.categories = store.categories.map((c) => (c.id === cat.id ? cat : c))
    }
    return {
      category: { ...cat, path: getCategoryPath(store.categories, cat.id) },
      created: ensured.createdCount > 0,
      createdCount: ensured.createdCount,
      commitMessage: `ensure rule category path "${getCategoryPath(store.categories, cat.id)}"`,
    }
  }

  const name = input.name?.trim()
  if (!name) throw new Error('Category name or categoryPath is required')
  const parentId = resolvedParentId ?? null
  const siblingCount = store.categories.filter((c) => c.parentId === parentId).length
  const created: RuleCategory = {
    id: input.categoryId?.trim() || `rcat-${crypto.randomUUID().slice(0, 8)}`,
    name,
    parentId,
    order: input.order ?? siblingCount,
    ...(input.description?.trim() ? { description: input.description.trim() } : {}),
  }
  store.categories = [...store.categories, created]
  return {
    category: { ...created, path: getCategoryPath(store.categories, created.id) },
    created: true,
    commitMessage: `create rule category "${getCategoryPath(store.categories, created.id)}"`,
  }
}

export function createRule(
  slices: DomainSlices,
  input: {
    title: string
    description?: string
    mistake?: string
    learning?: string
    realization?: string
    mistakeCount?: number
    categoryId?: string | null
    categoryPath?: string | null
    categoryName?: string | null
    createCategoryIfMissing?: boolean
    internalized?: boolean
    order?: number
  }
) {
  const title = input.title.trim()
  if (!title) throw new Error('Rule title cannot be empty')

  const { categoryId, createdCategories } = resolveCategoryTarget(slices, {
    categoryId: input.categoryId,
    categoryPath: input.categoryPath,
    categoryName: input.categoryName,
    createCategoryIfMissing: input.createCategoryIfMissing,
  })
  const finalCategoryId = categoryId ?? null

  const now = new Date().toISOString()
  const siblingCount = slices.rules.state.rules.filter(
    (r) => r.categoryId === finalCategoryId
  ).length
  const internalized = Boolean(input.internalized)

  const rule: Rule = {
    id: `rule-${crypto.randomUUID().slice(0, 8)}`,
    title,
    ...(input.description?.trim() ? { description: input.description.trim() } : {}),
    ...(input.mistake?.trim() ? { mistake: input.mistake.trim() } : {}),
    ...(input.learning?.trim() ? { learning: input.learning.trim() } : {}),
    ...(input.realization?.trim() ? { realization: input.realization.trim() } : {}),
    ...(input.mistakeCount !== undefined ? { mistakeCount: Math.max(0, Math.round(input.mistakeCount)) } : {}),
    categoryId: finalCategoryId,
    internalized,
    ...(internalized ? { internalizedAt: now } : {}),
    order: input.order ?? siblingCount,
    createdAt: now,
    updatedAt: now,
  }

  slices.rules.state.rules = [...slices.rules.state.rules, rule]
  const categoryPath = getCategoryPath(slices.rules.state.categories, rule.categoryId)
  return {
    rule: { ...rule, categoryPath },
    createdCategories,
    commitMessage: `create rule "${rule.title}" in ${categoryPath}`,
  }
}

export function updateRule(
  slices: DomainSlices,
  input: {
    ruleId?: string
    matchTitle?: string
    title?: string
    description?: string | null
    mistake?: string | null
    learning?: string | null
    realization?: string | null
    mistakeCount?: number | null
    categoryId?: string | null
    categoryPath?: string | null
    categoryName?: string | null
    createCategoryIfMissing?: boolean
    internalized?: boolean
    order?: number
  }
) {
  const existing = findRuleByRef(slices.rules.state.rules, {
    ruleId: input.ruleId,
    title: input.matchTitle,
  })
  if (!existing) {
    throw new Error(`Rule not found: "${input.ruleId ?? input.matchTitle ?? ''}"`)
  }

  const now = new Date().toISOString()
  const next: Rule = { ...existing, updatedAt: now }

  if (input.title !== undefined) {
    const trimmed = input.title.trim()
    if (!trimmed) throw new Error('Rule title cannot be empty')
    next.title = trimmed
  }
  if (input.description === null) delete next.description
  else if (input.description !== undefined) {
    const trimmed = input.description.trim()
    if (trimmed) next.description = trimmed
    else delete next.description
  }

  const applyOptionalText = (key: 'mistake' | 'learning' | 'realization', value: string | null | undefined) => {
    if (value === null) delete next[key]
    else if (value !== undefined) {
      const trimmed = value.trim()
      if (trimmed) next[key] = trimmed
      else delete next[key]
    }
  }
  applyOptionalText('mistake', input.mistake)
  applyOptionalText('learning', input.learning)
  applyOptionalText('realization', input.realization)
  if (input.mistakeCount === null) delete next.mistakeCount
  else if (input.mistakeCount !== undefined) {
    next.mistakeCount = Math.max(0, Math.round(input.mistakeCount))
  }

  const resolvedCat = resolveCategoryTarget(slices, {
    categoryId: input.categoryId,
    categoryPath: input.categoryPath,
    categoryName: input.categoryName,
    createCategoryIfMissing: input.createCategoryIfMissing,
  })
  if (resolvedCat.categoryId !== undefined) {
    next.categoryId = resolvedCat.categoryId
  }

  if (input.internalized !== undefined && input.internalized !== existing.internalized) {
    next.internalized = input.internalized
    if (input.internalized) next.internalizedAt = now
    else delete next.internalizedAt
  }
  if (input.order !== undefined) next.order = input.order

  slices.rules.state.rules = slices.rules.state.rules.map((r) =>
    r.id === existing.id ? next : r
  )
  const categoryPath = getCategoryPath(slices.rules.state.categories, next.categoryId)
  return {
    rule: { ...next, categoryPath },
    commitMessage: `update rule "${next.title}"`,
  }
}

export function toggleRuleInternalized(
  slices: DomainSlices,
  input: {
    ruleId?: string
    title?: string
    internalized?: boolean
  }
) {
  const existing = findRuleByRef(slices.rules.state.rules, input)
  if (!existing) {
    throw new Error(`Rule not found: "${input.ruleId ?? input.title ?? ''}"`)
  }

  const nextVal = input.internalized !== undefined ? input.internalized : !existing.internalized
  const now = new Date().toISOString()
  const next: Rule = {
    ...existing,
    internalized: nextVal,
    updatedAt: now,
  }
  if (nextVal) next.internalizedAt = now
  else delete next.internalizedAt

  slices.rules.state.rules = slices.rules.state.rules.map((r) =>
    r.id === existing.id ? next : r
  )
  return {
    rule: { ...next, categoryPath: getCategoryPath(slices.rules.state.categories, next.categoryId) },
    internalized: nextVal,
    commitMessage: `${nextVal ? 'mark internalized' : 'mark active'}: rule "${next.title}"`,
  }
}

export function deleteRule(
  slices: DomainSlices,
  input: { ruleId?: string; title?: string }
) {
  const existing = findRuleByRef(slices.rules.state.rules, input)
  if (!existing) {
    throw new Error(`Rule not found: "${input.ruleId ?? input.title ?? ''}"`)
  }
  slices.rules.state.rules = slices.rules.state.rules.filter((r) => r.id !== existing.id)
  return {
    deletedRuleId: existing.id,
    title: existing.title,
    commitMessage: `delete rule "${existing.title}"`,
  }
}

export function logRuleMistake(
  slices: DomainSlices,
  input: {
    ruleId?: string
    title?: string
    date?: string
    note?: string
    setCount?: number
    removeEventId?: string
  }
) {
  const existing = findRuleByRef(slices.rules.state.rules, {
    ruleId: input.ruleId,
    title: input.title,
  })
  if (!existing) {
    throw new Error(`Rule not found: "${input.ruleId ?? input.title ?? ''}"`)
  }

  const now = new Date().toISOString()
  const prevEvents = existing.mistakeEvents ?? []
  const prevCount = existing.mistakeCount ?? prevEvents.length
  let next: Rule = { ...existing, updatedAt: now }
  let commitMessage: string

  if (input.removeEventId) {
    const nextEvents = prevEvents.filter((e) => e.id !== input.removeEventId)
    if (nextEvents.length === prevEvents.length) {
      throw new Error(`Mistake event not found: "${input.removeEventId}"`)
    }
    next = {
      ...next,
      mistakeEvents: nextEvents,
      mistakeCount: Math.max(0, prevCount - 1),
    }
    commitMessage = `remove mistake event on rule "${existing.title}"`
  } else if (input.setCount !== undefined) {
    if (!Number.isFinite(input.setCount) || input.setCount < 0) {
      throw new Error(`Invalid mistake count: ${input.setCount}`)
    }
    next = {
      ...next,
      mistakeCount: Math.round(input.setCount),
    }
    commitMessage = `set mistake count (${next.mistakeCount}) on rule "${existing.title}"`
  } else {
    const date = input.date?.trim() || now.slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new Error(`Invalid mistake event date "${date}" (expected YYYY-MM-DD)`)
    }
    const note = input.note?.trim()
    const event: RuleMistakeEvent = {
      id: `rm-${crypto.randomUUID().slice(0, 8)}`,
      date,
      ...(note ? { note } : {}),
    }
    next = {
      ...next,
      mistakeEvents: [event, ...prevEvents],
      mistakeCount: prevCount + 1,
    }
    commitMessage = `log repeat mistake #${next.mistakeCount} on rule "${existing.title}"`
  }

  slices.rules.state.rules = slices.rules.state.rules.map((r) =>
    r.id === existing.id ? next : r
  )
  return {
    rule: { ...next, categoryPath: getCategoryPath(slices.rules.state.categories, next.categoryId) },
    mistakeCount: next.mistakeCount ?? next.mistakeEvents?.length ?? 0,
    commitMessage,
  }
}

export function organizeRules(
  slices: DomainSlices,
  input: {
    ensureCategoryPaths?: string[]
    reparentCategories?: {
      categoryId?: string
      categoryPath?: string
      parentId?: string | null
      parentPath?: string | null
      order?: number
    }[]
    moveRules?: {
      ruleId?: string
      title?: string
      categoryId?: string | null
      categoryPath?: string | null
      order?: number
      internalized?: boolean
    }[]
    createMissingCategories?: boolean
  }
) {
  const store = slices.rules.state
  const createMissing = input.createMissingCategories !== false
  let createdCategories = 0
  let movedCategories = 0
  let updatedRules = 0

  for (const pathStr of input.ensureCategoryPaths ?? []) {
    const ensured = ensureCategoryPath(store.categories, pathStr)
    store.categories = ensured.categories
    createdCategories += ensured.createdCount
  }

  for (const move of input.reparentCategories ?? []) {
    const target = findCategoryByRef(store.categories, {
      categoryId: move.categoryId,
      categoryPath: move.categoryPath,
    })
    if (!target) {
      throw new Error(
        `Rule category not found: "${move.categoryId ?? move.categoryPath ?? ''}"`
      )
    }

    let nextParentId: string | null = target.parentId
    if (move.parentId !== undefined || move.parentPath !== undefined) {
      const resolved = resolveCategoryTarget(slices, {
        categoryId: move.parentId,
        categoryPath: move.parentPath,
        createCategoryIfMissing: createMissing,
      })
      createdCategories += resolved.createdCategories
      nextParentId = resolved.categoryId ?? null
    }

    if (wouldCreateCategoryCycle(store.categories, target.id, nextParentId)) {
      throw new Error(
        `Cannot move category "${target.name}" under itself or one of its descendants`
      )
    }
    store.categories = store.categories.map((c) =>
      c.id === target.id
        ? {
            ...c,
            parentId: nextParentId,
            ...(move.order !== undefined ? { order: move.order } : {}),
          }
        : c
    )
    movedCategories++
  }

  const now = new Date().toISOString()
  for (const move of input.moveRules ?? []) {
    const rule = findRuleByRef(store.rules, { ruleId: move.ruleId, title: move.title })
    if (!rule) {
      throw new Error(`Rule not found: "${move.ruleId ?? move.title ?? ''}"`)
    }
    const next: Rule = { ...rule, updatedAt: now }
    if (move.categoryId !== undefined || move.categoryPath !== undefined) {
      const resolved = resolveCategoryTarget(slices, {
        categoryId: move.categoryId,
        categoryPath: move.categoryPath,
        createCategoryIfMissing: createMissing,
      })
      createdCategories += resolved.createdCategories
      next.categoryId = resolved.categoryId ?? null
    }
    if (move.order !== undefined) next.order = move.order
    if (move.internalized !== undefined && move.internalized !== rule.internalized) {
      next.internalized = move.internalized
      if (move.internalized) next.internalizedAt = now
      else delete next.internalizedAt
    }
    store.rules = store.rules.map((r) => (r.id === rule.id ? next : r))
    updatedRules++
  }

  const built = buildRuleTree(store.categories, store.rules)
  return {
    createdCategories,
    movedCategories,
    updatedRules,
    stats: built.stats,
    tree: built.tree,
    commitMessage: `organize rules (${createdCategories} new categories, ${movedCategories} moved categories, ${updatedRules} updated rules)`,
  }
}
