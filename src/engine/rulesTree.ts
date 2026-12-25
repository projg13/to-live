import type {
  Rule,
  RuleCategory,
  RuleCategoryNode,
  RuleMasterEntry,
  RuleStats,
} from '../types/rules.ts'

export type RuleCategoryDeleteMode = 'promote' | 'uncategorize' | 'cascade'

export const UNCATEGORIZED_LABEL = 'Uncategorized'
export const CATEGORY_PATH_SEP = ' > '

export function normalizeCategoryPathParts(rawPath: string): string[] {
  return rawPath
    .split(/\s*(?:>|\/)\s*/)
    .map((p) => p.trim())
    .filter(Boolean)
}

export function getCategoryPathNames(
  categories: RuleCategory[],
  categoryId: string | null
): string[] {
  if (!categoryId) return []
  const byId = new Map(categories.map((c) => [c.id, c]))
  const parts: string[] = []
  const visited = new Set<string>()
  let cursor: string | null = categoryId
  while (cursor) {
    if (visited.has(cursor)) break
    visited.add(cursor)
    const cat = byId.get(cursor)
    if (!cat) break
    parts.unshift(cat.name)
    cursor = cat.parentId
  }
  return parts
}

export function getCategoryPath(
  categories: RuleCategory[],
  categoryId: string | null
): string {
  const names = getCategoryPathNames(categories, categoryId)
  return names.length > 0 ? names.join(CATEGORY_PATH_SEP) : UNCATEGORIZED_LABEL
}

export function wouldCreateCategoryCycle(
  categories: RuleCategory[],
  categoryId: string,
  nextParentId: string | null
): boolean {
  if (nextParentId === null) return false
  if (nextParentId === categoryId) return true
  const byId = new Map(categories.map((c) => [c.id, c]))
  const visited = new Set<string>([categoryId])
  let cursor: string | null = nextParentId
  while (cursor) {
    if (visited.has(cursor)) return true
    visited.add(cursor)
    cursor = byId.get(cursor)?.parentId ?? null
  }
  return false
}

export function getDescendantCategoryIds(
  categories: RuleCategory[],
  rootCategoryId: string
): Set<string> {
  const childrenByParent = new Map<string, string[]>()
  for (const cat of categories) {
    if (!cat.parentId) continue
    const list = childrenByParent.get(cat.parentId) ?? []
    list.push(cat.id)
    childrenByParent.set(cat.parentId, list)
  }

  const result = new Set<string>([rootCategoryId])
  const stack = [rootCategoryId]
  while (stack.length > 0) {
    const cur = stack.pop()!
    for (const childId of childrenByParent.get(cur) ?? []) {
      if (!result.has(childId)) {
        result.add(childId)
        stack.push(childId)
      }
    }
  }
  return result
}

function compareCategories(a: RuleCategory, b: RuleCategory): number {
  if (a.order !== b.order) return a.order - b.order
  return a.name.localeCompare(b.name)
}

function compareRules(a: Rule, b: Rule): number {
  if (a.order !== b.order) return a.order - b.order
  return a.title.localeCompare(b.title)
}

function computeStats(rules: Rule[]): RuleStats {
  let internalized = 0
  for (const r of rules) {
    if (r.internalized) internalized++
  }
  return {
    total: rules.length,
    internalized,
    active: rules.length - internalized,
  }
}

export function buildRuleTree(
  categories: RuleCategory[],
  rules: Rule[]
): {
  tree: RuleCategoryNode[]
  uncategorizedRules: Rule[]
  stats: RuleStats & { uncategorized: number; categoryCount: number }
} {
  const byId = new Set(categories.map((c) => c.id))
  const childrenByParent = new Map<string | null, RuleCategory[]>()
  for (const cat of categories) {
    const safeParent = cat.parentId && byId.has(cat.parentId) ? cat.parentId : null
    const list = childrenByParent.get(safeParent) ?? []
    list.push(cat)
    childrenByParent.set(safeParent, list)
  }
  for (const list of childrenByParent.values()) {
    list.sort(compareCategories)
  }

  const rulesByCategory = new Map<string | null, Rule[]>()
  for (const rule of rules) {
    const safeCat = rule.categoryId && byId.has(rule.categoryId) ? rule.categoryId : null
    const list = rulesByCategory.get(safeCat) ?? []
    list.push(rule)
    rulesByCategory.set(safeCat, list)
  }
  for (const list of rulesByCategory.values()) {
    list.sort(compareRules)
  }

  const visited = new Set<string>()
  const buildNode = (cat: RuleCategory, parentPathNames: string[], depth: number): RuleCategoryNode => {
    visited.add(cat.id)
    const pathNames = [...parentPathNames, cat.name]
    const directRules = rulesByCategory.get(cat.id) ?? []
    const directStats = computeStats(directRules)
    const children = (childrenByParent.get(cat.id) ?? [])
      .filter((child) => !visited.has(child.id))
      .map((child) => buildNode(child, pathNames, depth + 1))

    const stats: RuleStats = {
      total: directStats.total + children.reduce((sum, ch) => sum + ch.stats.total, 0),
      internalized:
        directStats.internalized + children.reduce((sum, ch) => sum + ch.stats.internalized, 0),
      active: directStats.active + children.reduce((sum, ch) => sum + ch.stats.active, 0),
    }

    return {
      category: cat,
      path: pathNames.join(CATEGORY_PATH_SEP),
      pathNames,
      depth,
      rules: directRules,
      children,
      directStats,
      stats,
    }
  }

  const tree = (childrenByParent.get(null) ?? [])
    .filter((root) => !visited.has(root.id))
    .map((root) => buildNode(root, [], 0))

  const uncategorizedRules = rulesByCategory.get(null) ?? []
  const totalStats = computeStats(rules)

  return {
    tree,
    uncategorizedRules,
    stats: {
      ...totalStats,
      uncategorized: uncategorizedRules.length,
      categoryCount: categories.length,
    },
  }
}

export function buildMasterRuleList(
  categories: RuleCategory[],
  rules: Rule[]
): RuleMasterEntry[] {
  const byId = new Set(categories.map((c) => c.id))
  return rules
    .map((rule): RuleMasterEntry => {
      const safeCat = rule.categoryId && byId.has(rule.categoryId) ? rule.categoryId : null
      const categoryPathNames = getCategoryPathNames(categories, safeCat)
      return {
        ...rule,
        categoryId: safeCat,
        categoryPathNames,
        categoryPath:
          categoryPathNames.length > 0 ? categoryPathNames.join(CATEGORY_PATH_SEP) : UNCATEGORIZED_LABEL,
      }
    })
    .sort((a, b) => {
      const aUncat = a.categoryId === null ? 1 : 0
      const bUncat = b.categoryId === null ? 1 : 0
      if (aUncat !== bUncat) return aUncat - bUncat
      const pathCmp = a.categoryPath.localeCompare(b.categoryPath)
      if (pathCmp !== 0) return pathCmp
      return compareRules(a, b)
    })
}

export function flattenCategoryOptions(
  categories: RuleCategory[]
): { id: string; name: string; path: string; depth: number; parentId: string | null }[] {
  const byId = new Set(categories.map((c) => c.id))
  const childrenByParent = new Map<string | null, RuleCategory[]>()
  for (const cat of categories) {
    const safeParent = cat.parentId && byId.has(cat.parentId) ? cat.parentId : null
    const list = childrenByParent.get(safeParent) ?? []
    list.push(cat)
    childrenByParent.set(safeParent, list)
  }
  for (const list of childrenByParent.values()) {
    list.sort(compareCategories)
  }

  const out: { id: string; name: string; path: string; depth: number; parentId: string | null }[] = []
  const visited = new Set<string>()
  const walk = (cat: RuleCategory, prefix: string[], depth: number) => {
    if (visited.has(cat.id)) return
    visited.add(cat.id)
    const names = [...prefix, cat.name]
    out.push({
      id: cat.id,
      name: cat.name,
      path: names.join(CATEGORY_PATH_SEP),
      depth,
      parentId: cat.parentId && byId.has(cat.parentId) ? cat.parentId : null,
    })
    for (const child of childrenByParent.get(cat.id) ?? []) {
      walk(child, names, depth + 1)
    }
  }
  for (const root of childrenByParent.get(null) ?? []) {
    walk(root, [], 0)
  }
  return out
}

export function resolveCategoryDelete(
  categories: RuleCategory[],
  rules: Rule[],
  categoryId: string,
  mode: RuleCategoryDeleteMode = 'promote'
): { categories: RuleCategory[]; rules: Rule[]; removedCategoryIds: string[]; removedRuleIds: string[] } {
  const target = categories.find((c) => c.id === categoryId)
  if (!target) {
    return { categories, rules, removedCategoryIds: [], removedRuleIds: [] }
  }

  if (mode === 'cascade') {
    const subtree = getDescendantCategoryIds(categories, categoryId)
    const removedRules = rules.filter((r) => r.categoryId !== null && subtree.has(r.categoryId))
    return {
      categories: categories.filter((c) => !subtree.has(c.id)),
      rules: rules.filter((r) => r.categoryId === null || !subtree.has(r.categoryId)),
      removedCategoryIds: [...subtree],
      removedRuleIds: removedRules.map((r) => r.id),
    }
  }

  const nextCategories = categories
    .filter((c) => c.id !== categoryId)
    .map((c) => (c.parentId === categoryId ? { ...c, parentId: target.parentId } : c))

  const nextRuleCategory = mode === 'uncategorize' ? null : target.parentId
  const nextRules = rules.map((r) =>
    r.categoryId === categoryId ? { ...r, categoryId: nextRuleCategory } : r
  )

  return {
    categories: nextCategories,
    rules: nextRules,
    removedCategoryIds: [categoryId],
    removedRuleIds: [],
  }
}
