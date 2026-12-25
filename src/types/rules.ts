export interface RuleCategory {
  id: string
  name: string
  parentId: string | null   // null = root category
  order: number             // sibling display order (0-indexed)
  description?: string
}

export interface RuleMistakeEvent {
  id: string
  date: string              // YYYY-MM-DD
  note?: string             // brief context for this repeat occurrence
}

export interface Rule {
  id: string
  title: string             // concise personal rule statement
  description?: string      // optional details, trigger, or notes
  mistake?: string          // mistake / incident that sparked this rule
  learning?: string         // key learning / takeaway
  realization?: string      // core realization explaining why this rule exists
  mistakeCount?: number     // how many times the mistake was repeated
  mistakeEvents?: RuleMistakeEvent[] // log of individual repeat occurrences
  categoryId: string | null // null = Uncategorized
  internalized: boolean     // true once the rule is internalized
  internalizedAt?: string   // ISO timestamp set when marked internalized
  order: number             // display order within category / master list
  createdAt: string         // ISO timestamp
  updatedAt: string         // ISO timestamp
}

export interface RuleStats {
  total: number
  internalized: number
  active: number
}

export interface RuleCategoryNode {
  category: RuleCategory
  path: string              // e.g. "Health > Sleep > Wind-down"
  pathNames: string[]
  depth: number
  rules: Rule[]             // direct rules in this category
  children: RuleCategoryNode[]
  directStats: RuleStats
  stats: RuleStats          // recursive roll-up including descendants
}

export interface RuleMasterEntry extends Rule {
  categoryPath: string      // e.g. "Health > Sleep" or "Uncategorized"
  categoryPathNames: string[]
}
