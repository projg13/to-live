import { useMemo, useState } from 'react'
import { useRulesStore } from '../store/rulesStore'
import type { Rule, RuleCategory, RuleCategoryNode } from '../types/rules'
import {
  UNCATEGORIZED_LABEL,
  buildMasterRuleList,
  buildRuleTree,
  flattenCategoryOptions,
  getDescendantCategoryIds,
  wouldCreateCategoryCycle,
  type RuleCategoryDeleteMode,
} from '../engine/rulesTree'

const PlusIcon = () => (
  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
  </svg>
)

const CheckIcon = () => (
  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
  </svg>
)

const TrashIcon = () => (
  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
  </svg>
)

const EditIcon = () => (
  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
  </svg>
)

type StatusFilter = 'all' | 'active' | 'internalized'
type ViewMode = 'tree' | 'master'

function RulesPanel() {
  const {
    categories,
    rules,
    addCategory,
    updateCategory,
    deleteCategory,
    addRule,
    updateRule,
    deleteRule,
    toggleInternalized,
    logMistakeEvent,
    removeMistakeEvent,
    setMistakeCount,
  } = useRulesStore()

  const [viewMode, setViewMode] = useState<ViewMode>('tree')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [categoryFilter, setCategoryFilter] = useState<string>('all')
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set())
  const [openEventRuleId, setOpenEventRuleId] = useState<string | null>(null)
  const [eventDate, setEventDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [eventNote, setEventNote] = useState('')

  const [creatingRuleFor, setCreatingRuleFor] = useState<string | null | undefined>(undefined)
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null)
  const [creatingCategoryParent, setCreatingCategoryParent] = useState<string | null | undefined>(
    undefined
  )
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null)
  const [deletingCategoryId, setDeletingCategoryId] = useState<string | null>(null)

  const categoryOptions = useMemo(() => flattenCategoryOptions(categories), [categories])

  const filteredRules = useMemo(() => {
    const q = search.trim().toLowerCase()
    const allowedCatIds =
      categoryFilter !== 'all' && categoryFilter !== '__uncategorized__'
        ? getDescendantCategoryIds(categories, categoryFilter)
        : null

    return rules.filter((rule) => {
      if (statusFilter === 'active' && rule.internalized) return false
      if (statusFilter === 'internalized' && !rule.internalized) return false

      if (viewMode === 'master') {
        if (categoryFilter === '__uncategorized__' && rule.categoryId !== null) return false
        if (allowedCatIds && (rule.categoryId === null || !allowedCatIds.has(rule.categoryId))) {
          return false
        }
      }

      if (q) {
        const catPath =
          categoryOptions.find((c) => c.id === rule.categoryId)?.path.toLowerCase() ??
          UNCATEGORIZED_LABEL.toLowerCase()
        const eventNotes = (rule.mistakeEvents ?? []).map((e) => e.note ?? '').join(' ')
        const hay = `${rule.title} ${rule.description ?? ''} ${rule.mistake ?? ''} ${rule.learning ?? ''} ${rule.realization ?? ''} ${eventNotes} ${catPath}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [rules, categories, categoryOptions, search, statusFilter, categoryFilter, viewMode])

  const hasActiveFilter = search.trim() !== '' || statusFilter !== 'all'

  const { tree, uncategorizedRules, stats: overallStats } = useMemo(
    () => buildRuleTree(categories, rules),
    [categories, rules]
  )

  const filteredTree = useMemo(
    () => buildRuleTree(categories, filteredRules),
    [categories, filteredRules]
  )

  const masterList = useMemo(
    () => buildMasterRuleList(categories, filteredRules),
    [categories, filteredRules]
  )

  const pct =
    overallStats.total > 0 ? Math.round((overallStats.internalized / overallStats.total) * 100) : 0

  const toggleCollapse = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const expandAll = () => setCollapsedIds(new Set())
  const collapseAll = () => setCollapsedIds(new Set(categories.map((c) => c.id)))

  const handleSaveCategory = (
    payload: { name: string; parentId: string | null; description?: string; order: number },
    existingId?: string
  ) => {
    if (existingId) {
      updateCategory(existingId, payload)
      setEditingCategoryId(null)
    } else {
      addCategory({
        id: crypto.randomUUID(),
        ...payload,
      })
      setCreatingCategoryParent(undefined)
    }
  }

  const handleSaveRule = (
    payload: {
      title: string
      description?: string
      mistake?: string
      learning?: string
      realization?: string
      mistakeCount?: number
      categoryId: string | null
      internalized: boolean
      order: number
    },
    existing?: Rule
  ) => {
    const now = new Date().toISOString()
    if (existing) {
      updateRule(existing.id, {
        ...payload,
        updatedAt: now,
      })
      setEditingRuleId(null)
    } else {
      addRule({
        id: crypto.randomUUID(),
        ...payload,
        ...(payload.internalized ? { internalizedAt: now } : {}),
        createdAt: now,
        updatedAt: now,
      })
      setCreatingRuleFor(undefined)
    }
  }

  const renderRuleRow = (
    rule: Rule,
    options?: { categoryPath?: string; keyPrefix?: string }
  ) => {
    if (editingRuleId === rule.id) {
      return (
        <div
          key={`${options?.keyPrefix ?? ''}edit-${rule.id}`}
          className="bg-slate-950 border border-cyan-700/60 rounded-xl p-3"
        >
          <RuleEditor
            initial={rule}
            categoryOptions={categoryOptions}
            onSave={(payload) => handleSaveRule(payload, rule)}
            onCancel={() => setEditingRuleId(null)}
            onDelete={() => {
              deleteRule(rule.id)
              setEditingRuleId(null)
            }}
          />
        </div>
      )
    }

    const mistakeCount = rule.mistakeCount ?? rule.mistakeEvents?.length ?? 0
    const mistakeEvents = rule.mistakeEvents ?? []
    const isEventBoxOpen = openEventRuleId === rule.id

    return (
      <div
        key={`${options?.keyPrefix ?? ''}${rule.id}`}
        className={`rounded-xl border transition-all ${
          rule.internalized
            ? 'bg-emerald-950/15 border-emerald-900/40'
            : 'bg-slate-950/75 border-slate-800/80 hover:border-slate-700'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 px-3 py-2.5">
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <button
            type="button"
            onClick={() => toggleInternalized(rule.id)}
            aria-label={
              rule.internalized
                ? `Mark "${rule.title}" as not internalized`
                : `Mark "${rule.title}" as internalized`
            }
            aria-pressed={rule.internalized}
            title={rule.internalized ? 'Internalized — click to mark active' : 'Click to mark internalized'}
            className={`mt-0.5 shrink-0 px-2 py-1 rounded-lg text-[10px] font-bold border transition-all active:scale-95 cursor-pointer flex items-center gap-1 ${
              rule.internalized
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/30'
                : 'bg-slate-900 text-slate-400 border-slate-700 hover:text-emerald-300 hover:border-emerald-700/50'
            }`}
          >
            {rule.internalized ? <CheckIcon /> : <span className="w-2.5 h-2.5 rounded-full border border-current inline-block" />}
            <span className="hidden sm:inline">{rule.internalized ? 'Internalized' : 'Active'}</span>
          </button>

          <div
            onClick={() => {
              setEditingRuleId(rule.id)
              setCreatingRuleFor(undefined)
            }}
            className="min-w-0 flex-1 cursor-pointer space-y-1"
          >
            <div className="flex items-center gap-2 flex-wrap">
              <span
                className={`text-sm font-semibold break-words ${
                  rule.internalized ? 'text-emerald-200/90' : 'text-slate-100'
                }`}
              >
                {rule.title}
              </span>
              {options?.categoryPath && (
                <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-cyan-300/90 break-words">
                  {options.categoryPath}
                </span>
              )}
            </div>
            {rule.description && (
              <p className="text-xs text-slate-400 break-words whitespace-pre-wrap">
                {rule.description}
              </p>
            )}
            {(rule.mistake || rule.learning || rule.realization) && (
              <div className="pt-1 space-y-1 text-[11px] border-l-2 border-slate-800 pl-2.5">
                {rule.mistake && (
                  <p className="text-rose-300/90 break-words whitespace-pre-wrap">
                    <span className="font-bold uppercase tracking-wider text-[9px] text-rose-400 mr-1.5">
                      Mistake
                    </span>
                    {rule.mistake}
                  </p>
                )}
                {rule.learning && (
                  <p className="text-amber-200/90 break-words whitespace-pre-wrap">
                    <span className="font-bold uppercase tracking-wider text-[9px] text-amber-400 mr-1.5">
                      Learning
                    </span>
                    {rule.learning}
                  </p>
                )}
                {rule.realization && (
                  <p className="text-indigo-200/90 break-words whitespace-pre-wrap">
                    <span className="font-bold uppercase tracking-wider text-[9px] text-indigo-400 mr-1.5">
                      Realization
                    </span>
                    {rule.realization}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-1.5 flex-wrap shrink-0 pl-9 sm:pl-0">
          <div className="inline-flex items-center rounded-lg border border-rose-900/40 bg-rose-950/20 overflow-hidden">
            <button
              type="button"
              onClick={() => {
                setOpenEventRuleId(isEventBoxOpen ? null : rule.id)
                setEventDate(new Date().toISOString().slice(0, 10))
                setEventNote('')
              }}
              className="px-2 py-1 text-[10px] font-mono font-bold text-rose-300 hover:bg-rose-900/30 transition-all cursor-pointer"
              title="Open mistake repeat event log"
            >
              🔁 {mistakeCount}×
            </button>
            <button
              type="button"
              onClick={() => logMistakeEvent(rule.id)}
              className="px-1.5 py-1 text-[10px] font-bold text-rose-300 hover:text-rose-100 hover:bg-rose-800/40 border-l border-rose-900/40 transition-all cursor-pointer"
              title="Log another repeat of this mistake (+1)"
              aria-label={`Log repeat mistake for "${rule.title}"`}
            >
              +1
            </button>
          </div>
          <button
            type="button"
            onClick={() => toggleInternalized(rule.id)}
            className={`sm:hidden px-2 py-1 rounded-lg text-[10px] font-bold border transition-all cursor-pointer ${
              rule.internalized
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-700/40'
                : 'bg-slate-900 text-slate-400 border-slate-800'
            }`}
          >
            {rule.internalized ? 'Internalized' : 'Mark Internalized'}
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingRuleId(rule.id)
              setCreatingRuleFor(undefined)
            }}
            className="p-1.5 rounded-lg text-slate-400 hover:text-cyan-300 hover:bg-slate-800/80 transition-all cursor-pointer"
            title="Edit rule"
          >
            <EditIcon />
          </button>
          <button
            type="button"
            onClick={() => deleteRule(rule.id)}
            className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-950/30 transition-all cursor-pointer"
            title="Delete rule"
          >
            <TrashIcon />
          </button>
        </div>
        </div>

        {/* Mistake Repeat Event Box */}
        {isEventBoxOpen && (
          <div className="px-3 pb-3 pt-2.5 border-t border-rose-900/30 bg-rose-950/10 rounded-b-xl space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-rose-300">
                Mistake Repeat Log — repeated {mistakeCount} {mistakeCount === 1 ? 'time' : 'times'}
              </span>
              <div className="flex items-center gap-1.5">
                <label className="text-[10px] text-slate-400">Set count:</label>
                <input
                  type="number"
                  min={0}
                  value={mistakeCount}
                  onChange={(e) => setMistakeCount(rule.id, Number(e.target.value) || 0)}
                  className="w-16 px-2 py-0.5 text-[11px] font-mono bg-slate-950 border border-rose-900/40 rounded-lg text-rose-200 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="date"
                value={eventDate}
                onChange={(e) => setEventDate(e.target.value)}
                className="text-xs px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-slate-200 focus:outline-none sm:w-36"
              />
              <input
                type="text"
                value={eventNote}
                onChange={(e) => setEventNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    logMistakeEvent(rule.id, { date: eventDate, note: eventNote })
                    setEventNote('')
                  }
                }}
                placeholder="What happened this time? (optional)"
                className="text-xs px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-slate-200 focus:outline-none flex-1 min-w-0"
              />
              <button
                type="button"
                onClick={() => {
                  logMistakeEvent(rule.id, { date: eventDate, note: eventNote })
                  setEventNote('')
                }}
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-rose-500/25 hover:bg-rose-500/40 text-rose-200 border border-rose-700/40 cursor-pointer shrink-0"
              >
                + Log Repeat
              </button>
            </div>

            {mistakeEvents.length > 0 ? (
              <div className="space-y-1 max-h-40 overflow-y-auto pr-1">
                {mistakeEvents.map((ev) => (
                  <div
                    key={ev.id}
                    className="flex items-start justify-between gap-2 text-[11px] px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-slate-800/80"
                  >
                    <div className="min-w-0 flex-1 flex flex-wrap items-baseline gap-2">
                      <span className="font-mono text-[10px] text-rose-300/90 shrink-0">
                        {ev.date}
                      </span>
                      <span className="text-slate-300 break-words">
                        {ev.note || 'Repeated mistake'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeMistakeEvent(rule.id, ev.id)}
                      className="text-slate-500 hover:text-rose-400 px-1 cursor-pointer shrink-0"
                      title="Remove this event"
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[11px] italic text-slate-500">
                No individual repeat events logged yet. Tap +1 or Log Repeat whenever this mistake happens again.
              </p>
            )}
          </div>
        )}
      </div>
    )
  }

  const renderCategoryNode = (node: RuleCategoryNode) => {
    const { category, children, rules: directRules, stats } = node
    if (hasActiveFilter && stats.total === 0) return null

    const isCollapsed = !hasActiveFilter && collapsedIds.has(category.id)
    const isEditingCat = editingCategoryId === category.id
    const isDeletingCat = deletingCategoryId === category.id
    const isAddingSubCat = creatingCategoryParent === category.id
    const isAddingRule = creatingRuleFor === category.id

    const handleDeleteMode = (mode: RuleCategoryDeleteMode) => {
      deleteCategory(category.id, mode)
      setDeletingCategoryId(null)
    }

    return (
      <div
        key={category.id}
        className={`space-y-2 ${node.depth > 0 ? 'pl-2.5 sm:pl-4 ml-1 sm:ml-2 border-l border-slate-800/90' : ''}`}
      >
        <div className="bg-slate-950/50 border border-slate-800/80 rounded-2xl p-2.5 sm:p-3 space-y-2.5">
          {isEditingCat ? (
            <CategoryEditor
              initial={category}
              allCategories={categories}
              categoryOptions={categoryOptions}
              onSave={(payload) => handleSaveCategory(payload, category.id)}
              onCancel={() => setEditingCategoryId(null)}
            />
          ) : (
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <button
                type="button"
                onClick={() => toggleCollapse(category.id)}
                className="flex items-start sm:items-center gap-2 text-left min-w-0 flex-1 cursor-pointer"
              >
                <span className="text-slate-400 text-xs mt-0.5 sm:mt-0 shrink-0">
                  {isCollapsed ? '▸' : '▾'}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-slate-100 text-sm break-words">
                      {category.name}
                    </span>
                    <span
                      className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                        stats.total > 0 && stats.internalized === stats.total
                          ? 'bg-emerald-950/40 border-emerald-700/40 text-emerald-300'
                          : 'bg-slate-900 border-slate-800 text-slate-400'
                      }`}
                      title={`${stats.internalized} internalized out of ${stats.total} total rules (including subcategories)`}
                    >
                      {stats.internalized}/{stats.total}
                    </span>
                  </div>
                  {category.description && (
                    <p className="text-[11px] text-slate-400 break-words mt-0.5">
                      {category.description}
                    </p>
                  )}
                </div>
              </button>

              <div className="flex items-center gap-1 flex-wrap justify-end shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setCollapsedIds((prev) => {
                      const next = new Set(prev)
                      next.delete(category.id)
                      return next
                    })
                    setCreatingRuleFor(category.id)
                    setEditingRuleId(null)
                  }}
                  className="px-2 py-1 rounded-lg text-[10px] font-bold bg-cyan-950/30 hover:bg-cyan-900/40 text-cyan-300 border border-cyan-800/40 cursor-pointer"
                >
                  + Rule
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCollapsedIds((prev) => {
                      const next = new Set(prev)
                      next.delete(category.id)
                      return next
                    })
                    setCreatingCategoryParent(category.id)
                    setEditingCategoryId(null)
                  }}
                  className="px-2 py-1 rounded-lg text-[10px] font-bold bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700/80 cursor-pointer"
                >
                  + Sub
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingCategoryId(category.id)
                    setCreatingCategoryParent(undefined)
                  }}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-cyan-300 hover:bg-slate-800 cursor-pointer"
                  title="Edit category"
                >
                  <EditIcon />
                </button>
                <button
                  type="button"
                  onClick={() => setDeletingCategoryId(isDeletingCat ? null : category.id)}
                  className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-950/30 cursor-pointer"
                  title="Delete category"
                >
                  <TrashIcon />
                </button>
              </div>
            </div>
          )}

          {isDeletingCat && (
            <div className="bg-rose-950/20 border border-rose-900/40 rounded-xl p-2.5 space-y-2">
              <p className="text-xs text-rose-200 font-semibold">
                Delete "{category.name}"? Choose what to do with its items:
              </p>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => handleDeleteMode('promote')}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 cursor-pointer"
                >
                  Promote up
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteMode('uncategorize')}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-amber-950/40 hover:bg-amber-900/40 text-amber-300 border border-amber-800/40 cursor-pointer"
                >
                  Move rules to Uncategorized
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteMode('cascade')}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-rose-600/30 hover:bg-rose-600/50 text-rose-200 border border-rose-700/50 cursor-pointer"
                >
                  Delete subtree & rules
                </button>
                <button
                  type="button"
                  onClick={() => setDeletingCategoryId(null)}
                  className="px-2.5 py-1 rounded-lg text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {!isCollapsed && (
            <div className="space-y-2 pt-1">
              {isAddingSubCat && (
                <div className="bg-slate-950 border border-slate-700 rounded-xl p-3">
                  <CategoryEditor
                    defaultParentId={category.id}
                    allCategories={categories}
                    categoryOptions={categoryOptions}
                    onSave={(payload) => handleSaveCategory(payload)}
                    onCancel={() => setCreatingCategoryParent(undefined)}
                  />
                </div>
              )}

              {isAddingRule && (
                <div className="bg-slate-950 border border-cyan-700/60 rounded-xl p-3">
                  <RuleEditor
                    defaultCategoryId={category.id}
                    categoryOptions={categoryOptions}
                    onSave={(payload) => handleSaveRule(payload)}
                    onCancel={() => setCreatingRuleFor(undefined)}
                  />
                </div>
              )}

              {directRules.map((rule) => renderRuleRow(rule))}
              {children.map((child) => renderCategoryNode(child))}

              {directRules.length === 0 &&
                children.length === 0 &&
                !isAddingRule &&
                !isAddingSubCat && (
                  <p className="text-[11px] italic text-slate-500 px-1">
                    No rules or subcategories yet.
                  </p>
                )}
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-5 text-slate-100">
      {/* Header + Summary */}
      <div className="border-b border-slate-800 pb-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-lg font-black tracking-wide text-slate-100">Rules & Principles</h3>
            <span className="text-[11px] font-mono font-bold px-2 py-0.5 rounded-full bg-emerald-950/40 border border-emerald-800/40 text-emerald-300">
              {overallStats.internalized}/{overallStats.total} internalized ({pct}%)
            </span>
          </div>
          <p className="text-xs text-slate-400">
            Organize personal rules in a category tree, browse the master list, and toggle each rule once internalized.
          </p>
          {overallStats.total > 0 && (
            <div className="w-full max-w-xs h-1.5 bg-slate-900 rounded-full overflow-hidden border border-slate-800">
              <div
                className="h-full bg-emerald-400 transition-all duration-300"
                style={{ width: `${pct}%` }}
              />
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <button
            type="button"
            onClick={() => {
              setCreatingCategoryParent(null)
              setEditingCategoryId(null)
            }}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 transition-all active:scale-95 cursor-pointer"
          >
            <PlusIcon /> Category
          </button>
          <button
            type="button"
            onClick={() => {
              setCreatingRuleFor(null)
              setEditingRuleId(null)
            }}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-cyan-500 hover:bg-cyan-600 text-slate-950 shadow-md shadow-cyan-950/20 transition-all active:scale-95 cursor-pointer"
          >
            <PlusIcon /> Rule
          </button>
        </div>
      </div>

      {/* View Switcher + Filters */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 flex-wrap">
        <div className="inline-flex p-1 bg-slate-950 border border-slate-800 rounded-xl self-start">
          <button
            type="button"
            onClick={() => setViewMode('tree')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              viewMode === 'tree'
                ? 'bg-slate-800 text-cyan-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            🌳 Tree View
          </button>
          <button
            type="button"
            onClick={() => setViewMode('master')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              viewMode === 'master'
                ? 'bg-slate-800 text-cyan-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            📋 Master List ({overallStats.total})
          </button>
        </div>

        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search rules or categories…"
          className="text-xs px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:ring-2 focus:ring-cyan-500/20 focus:outline-none flex-1 min-w-[160px]"
        />

        <div className="inline-flex p-1 bg-slate-950 border border-slate-800 rounded-xl self-start">
          {(['all', 'active', 'internalized'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold capitalize transition-all cursor-pointer ${
                statusFilter === st
                  ? st === 'internalized'
                    ? 'bg-emerald-950/60 text-emerald-300'
                    : 'bg-slate-800 text-slate-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {st}
            </button>
          ))}
        </div>

        {viewMode === 'master' && (
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="text-xs px-2.5 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none cursor-pointer max-w-full"
          >
            <option value="all">All Categories</option>
            <option value="__uncategorized__">Uncategorized</option>
            {categoryOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {'— '.repeat(opt.depth)}
                {opt.name} ({opt.path})
              </option>
            ))}
          </select>
        )}

        {viewMode === 'tree' && categories.length > 0 && (
          <div className="flex items-center gap-1.5 text-[11px]">
            <button
              type="button"
              onClick={expandAll}
              className="px-2 py-1 rounded-lg text-slate-400 hover:text-cyan-300 bg-slate-950 border border-slate-800 cursor-pointer"
            >
              Expand all
            </button>
            <button
              type="button"
              onClick={collapseAll}
              className="px-2 py-1 rounded-lg text-slate-400 hover:text-cyan-300 bg-slate-950 border border-slate-800 cursor-pointer"
            >
              Collapse all
            </button>
          </div>
        )}
      </div>

      {/* Root-level inline create forms */}
      {creatingCategoryParent === null && (
        <div className="bg-slate-950 border border-slate-700 rounded-2xl p-3.5">
          <CategoryEditor
            defaultParentId={null}
            allCategories={categories}
            categoryOptions={categoryOptions}
            onSave={(payload) => handleSaveCategory(payload)}
            onCancel={() => setCreatingCategoryParent(undefined)}
          />
        </div>
      )}

      {creatingRuleFor === null && (
        <div className="bg-slate-950 border border-cyan-700/60 rounded-2xl p-3.5">
          <RuleEditor
            defaultCategoryId={null}
            categoryOptions={categoryOptions}
            onSave={(payload) => handleSaveRule(payload)}
            onCancel={() => setCreatingRuleFor(undefined)}
          />
        </div>
      )}

      {/* Main Content */}
      {viewMode === 'tree' ? (
        <div className="space-y-3">
          {(hasActiveFilter ? filteredTree.tree : tree).map((node) => renderCategoryNode(node))}

          {(hasActiveFilter ? filteredTree.uncategorizedRules : uncategorizedRules).length > 0 && (
            <div className="bg-slate-950/50 border border-slate-800/80 rounded-2xl p-3 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="font-bold text-slate-300 text-sm">{UNCATEGORIZED_LABEL}</span>
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-400">
                    {
                      (hasActiveFilter ? filteredTree.uncategorizedRules : uncategorizedRules).filter(
                        (r) => r.internalized
                      ).length
                    }
                    /{(hasActiveFilter ? filteredTree.uncategorizedRules : uncategorizedRules).length}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setCreatingRuleFor(null)}
                  className="px-2 py-1 rounded-lg text-[10px] font-bold bg-cyan-950/30 hover:bg-cyan-900/40 text-cyan-300 border border-cyan-800/40 cursor-pointer"
                >
                  + Rule
                </button>
              </div>
              {(hasActiveFilter ? filteredTree.uncategorizedRules : uncategorizedRules).map((rule) =>
                renderRuleRow(rule, { keyPrefix: 'uncat-' })
              )}
            </div>
          )}

          {categories.length === 0 && rules.length === 0 && (
            <p className="text-sm italic text-slate-500 py-4">
              No rules or categories yet. Create a root category or add your first rule to get started.
            </p>
          )}
          {(categories.length > 0 || rules.length > 0) &&
            hasActiveFilter &&
            filteredRules.length === 0 && (
              <p className="text-sm italic text-slate-500 py-4">
                No rules match the current search/filter.
              </p>
            )}
        </div>
      ) : (
        <div className="space-y-2">
          {masterList.map((entry) =>
            renderRuleRow(entry, { categoryPath: entry.categoryPath, keyPrefix: 'master-' })
          )}
          {masterList.length === 0 && (
            <p className="text-sm italic text-slate-500 py-4">
              {rules.length === 0
                ? 'No rules added yet.'
                : 'No rules match the current search/filter.'}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

function CategoryEditor({
  initial,
  defaultParentId = null,
  allCategories,
  categoryOptions,
  onSave,
  onCancel,
}: {
  initial?: RuleCategory
  defaultParentId?: string | null
  allCategories: RuleCategory[]
  categoryOptions: { id: string; name: string; path: string; depth: number }[]
  onSave: (payload: { name: string; parentId: string | null; description?: string; order: number }) => void
  onCancel: () => void
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [parentId, setParentId] = useState<string>(initial ? (initial.parentId ?? '') : (defaultParentId ?? ''))
  const [description, setDescription] = useState(initial?.description ?? '')
  const [order, setOrder] = useState<number>(initial?.order ?? 0)

  const validParents = categoryOptions.filter((opt) => {
    if (!initial) return true
    return !wouldCreateCategoryCycle(allCategories, initial.id, opt.id)
  })

  return (
    <div className="space-y-2.5">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <div className="sm:col-span-2">
          <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-0.5">
            {initial ? 'Edit Category Name' : 'New Category Name'}
          </label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Health, Sleep, Deep Work"
            className="text-xs px-3 py-2 w-full bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:ring-1 focus:ring-cyan-500"
            autoFocus
          />
        </div>
        <div>
          <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-0.5">
            Parent Category
          </label>
          <select
            value={parentId}
            onChange={(e) => setParentId(e.target.value)}
            className="text-xs px-2.5 py-2 w-full bg-slate-900 border border-slate-700 rounded-lg text-slate-200 focus:outline-none cursor-pointer"
          >
            <option value="">(Root level)</option>
            {validParents.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.path}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
        <div className="sm:col-span-3">
          <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-0.5">
            Description (optional)
          </label>
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What belongs in this category?"
            className="text-xs px-3 py-1.5 w-full bg-slate-900 border border-slate-800 rounded-lg text-slate-200 focus:outline-none"
          />
        </div>
        <div>
          <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-0.5">
            Order
          </label>
          <input
            type="number"
            value={order}
            onChange={(e) => setOrder(Number(e.target.value) || 0)}
            className="text-xs px-2.5 py-1.5 w-full bg-slate-900 border border-slate-800 rounded-lg text-slate-200 font-mono focus:outline-none"
          />
        </div>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => {
            if (!name.trim()) return
            onSave({
              name: name.trim(),
              parentId: parentId || null,
              description: description.trim() || undefined,
              order,
            })
          }}
          className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold bg-cyan-500 hover:bg-cyan-600 text-slate-950 cursor-pointer"
        >
          <CheckIcon /> Save Category
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-slate-200 bg-slate-900 border border-slate-800 cursor-pointer"
        >
          Cancel
        </button>
      </div>
    </div>
  )
}

function RuleEditor({
  initial,
  defaultCategoryId = null,
  categoryOptions,
  onSave,
  onCancel,
  onDelete,
}: {
  initial?: Rule
  defaultCategoryId?: string | null
  categoryOptions: { id: string; name: string; path: string; depth: number }[]
  onSave: (payload: {
    title: string
    description?: string
    mistake?: string
    learning?: string
    realization?: string
    mistakeCount?: number
    categoryId: string | null
    internalized: boolean
    order: number
  }) => void
  onCancel: () => void
  onDelete?: () => void
}) {
  const [title, setTitle] = useState(initial?.title ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [mistake, setMistake] = useState(initial?.mistake ?? '')
  const [learning, setLearning] = useState(initial?.learning ?? '')
  const [realization, setRealization] = useState(initial?.realization ?? '')
  const [mistakeCount, setMistakeCount] = useState<number>(
    initial?.mistakeCount ?? initial?.mistakeEvents?.length ?? 0
  )
  const [categoryId, setCategoryId] = useState<string>(
    initial ? (initial.categoryId ?? '') : (defaultCategoryId ?? '')
  )
  const [internalized, setInternalized] = useState(initial?.internalized ?? false)
  const [order, setOrder] = useState<number>(initial?.order ?? 0)

  return (
    <div className="space-y-2.5">
      <div>
        <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-0.5">
          Rule Statement
        </label>
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="e.g. No phone in bed after 10:30 PM"
          className="text-xs px-3 py-2 w-full bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:ring-1 focus:ring-cyan-500"
          autoFocus
        />
      </div>

      <div>
        <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-0.5">
          Notes / Trigger (optional)
        </label>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={2}
          placeholder="How to apply it, trigger, or fallback…"
          className="text-xs px-3 py-1.5 w-full bg-slate-900 border border-slate-800 rounded-lg text-slate-200 focus:outline-none"
        />
      </div>

      <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl p-2.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
            Source of This Rule (Why you made it)
          </span>
          <label className="flex items-center gap-1.5 text-[10px] font-bold text-rose-300">
            <span>Times Repeated:</span>
            <input
              type="number"
              min={0}
              value={mistakeCount}
              onChange={(e) => setMistakeCount(Math.max(0, Number(e.target.value) || 0))}
              className="w-16 px-2 py-0.5 text-[11px] font-mono bg-slate-900 border border-rose-900/40 rounded-lg text-rose-200 focus:outline-none"
            />
          </label>
        </div>
        <div>
          <label className="text-[10px] font-bold text-rose-400 uppercase tracking-wider block mb-0.5">
            Mistake
          </label>
          <textarea
            value={mistake}
            onChange={(e) => setMistake(e.target.value)}
            rows={2}
            placeholder="What went wrong or kept repeating?"
            className="text-xs px-3 py-1.5 w-full bg-slate-900 border border-rose-900/40 rounded-lg text-slate-200 focus:outline-none"
          />
        </div>
        <div>
          <label className="text-[10px] font-bold text-amber-400 uppercase tracking-wider block mb-0.5">
            Learning
          </label>
          <textarea
            value={learning}
            onChange={(e) => setLearning(e.target.value)}
            rows={2}
            placeholder="What did you learn from that experience?"
            className="text-xs px-3 py-1.5 w-full bg-slate-900 border border-amber-900/40 rounded-lg text-slate-200 focus:outline-none"
          />
        </div>
        <div>
          <label className="text-[10px] font-bold text-indigo-400 uppercase tracking-wider block mb-0.5">
            Realization
          </label>
          <textarea
            value={realization}
            onChange={(e) => setRealization(e.target.value)}
            rows={2}
            placeholder="The deeper realization behind keeping this rule…"
            className="text-xs px-3 py-1.5 w-full bg-slate-900 border border-indigo-900/40 rounded-lg text-slate-200 focus:outline-none"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-end">
        <div className="sm:col-span-2">
          <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-0.5">
            Category
          </label>
          <select
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            className="text-xs px-2.5 py-2 w-full bg-slate-900 border border-slate-700 rounded-lg text-slate-200 focus:outline-none cursor-pointer"
          >
            <option value="">{UNCATEGORIZED_LABEL}</option>
            {categoryOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.path}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-0.5">
            Order
          </label>
          <input
            type="number"
            value={order}
            onChange={(e) => setOrder(Number(e.target.value) || 0)}
            className="text-xs px-2.5 py-2 w-full bg-slate-900 border border-slate-800 rounded-lg text-slate-200 font-mono focus:outline-none"
          />
        </div>
      </div>

      <label className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-300 cursor-pointer">
        <input
          type="checkbox"
          checked={internalized}
          onChange={(e) => setInternalized(e.target.checked)}
          className="rounded border-slate-700 bg-slate-900 text-emerald-500 h-4 w-4 cursor-pointer"
        />
        Internalized
      </label>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (!title.trim()) return
              onSave({
                title: title.trim(),
                description: description.trim() || undefined,
                mistake: mistake.trim() || undefined,
                learning: learning.trim() || undefined,
                realization: realization.trim() || undefined,
                mistakeCount: mistakeCount > 0 ? Math.round(mistakeCount) : 0,
                categoryId: categoryId || null,
                internalized,
                order,
              })
            }}
            className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold bg-cyan-500 hover:bg-cyan-600 text-slate-950 cursor-pointer"
          >
            <CheckIcon /> {initial ? 'Save Rule' : 'Add Rule'}
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-slate-200 bg-slate-900 border border-slate-800 cursor-pointer"
          >
            Cancel
          </button>
        </div>

        {onDelete && (
          <button
            type="button"
            onClick={onDelete}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold bg-rose-950/35 hover:bg-rose-900/30 text-rose-400 border border-rose-800/30 cursor-pointer"
          >
            <TrashIcon /> Delete
          </button>
        )}
      </div>
    </div>
  )
}

export default RulesPanel
