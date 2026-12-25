import { useState, useMemo } from 'react'
import { useMenuStore } from '../../store/menuStore'
import SearchBar from '../SearchBar'
import {
  analyzeKitchenPlan,
  resolveEffectiveScalingRule,
  roundQty,
  type IngredientRunwaySummary,
} from '../../engine/kitchenEngine'

function getLocalTodayIso(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function formatScalingBadge(ingId: string): string {
  const ing = useMenuStore.getState().ingredients.find((i) => i.id === ingId)
  const rule = resolveEffectiveScalingRule({}, ing)
  if (rule.mode === 'fixed') return '1× fixed'
  if (rule.mode === 'power') return `n^${rule.exponent ?? 0.65}`
  if (rule.mode === 'table') return 'table'
  return '1× linear'
}

export default function InventoryView() {
  const {
    ingredients,
    prePrepItems,
    recipes,
    eatingSlots,
    weekPlan,
    dateOverrides,
    shoppingList,
    cookedLogs,
    weighIngredient,
  } = useMenuStore()

  const [filter, setFilter] = useState<'all' | 'wall' | 'tight' | 'expiring'>('all')
  const [search, setSearch] = useState('')
  const [draftWeights, setDraftWeights] = useState<Record<string, string>>({})
  const todayIso = getLocalTodayIso()

  const analysis = useMemo(
    () =>
      analyzeKitchenPlan({
        ingredients,
        prePrepItems,
        recipes,
        eatingSlots,
        weekPlan,
        dateOverrides,
        shoppingList,
        cookedLogs,
        baseDate: todayIso,
      }),
    [ingredients, prePrepItems, recipes, eatingSlots, weekPlan, dateOverrides, shoppingList, cookedLogs, todayIso]
  )

  const q = search.trim().toLowerCase()
  const filtered = analysis.ingredientRunways.filter((item) => {
    if (filter === 'wall' && item.status !== 'wall') return false
    if (filter === 'tight' && item.status !== 'tight') return false
    if (filter === 'expiring' && item.surplusAlert === null) return false
    if (q && !`${item.name} ${item.category} ${item.unit}`.toLowerCase().includes(q)) return false
    return true
  })

  const saveWeighIn = (item: IngredientRunwaySummary) => {
    const raw = draftWeights[item.ingredientId]
    if (raw === undefined || raw.trim() === '') return
    const num = Number(raw)
    if (!Number.isFinite(num) || num < 0) return
    weighIngredient(item.ingredientId, num)
    setDraftWeights((prev) => {
      const next = { ...prev }
      delete next[item.ingredientId]
      return next
    })
  }

  return (
    <div className="space-y-4 animate-in fade-in duration-200">
      {/* Header & Summary */}
      <div className="bg-slate-900/60 p-4 border border-slate-800/80 rounded-3xl flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-100 flex items-center gap-1.5">
            <span>📦</span> Kitchen Inventory &amp; Runway ({analysis.horizonDays}-day lookahead)
          </h3>
          <p className="text-xs text-slate-400">
            Enter leftover weights from your weighing scale. Warnings trigger only when minimum dish requirements cannot be met.
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: 'all', label: `All (${analysis.ingredientRunways.length})` },
              {
                id: 'wall',
                label: `🚨 Walls (${analysis.ingredientRunways.filter((r) => r.status === 'wall').length})`,
              },
              {
                id: 'tight',
                label: `⚡ Tight (${analysis.ingredientRunways.filter((r) => r.status === 'tight').length})`,
              },
              {
                id: 'expiring',
                label: `⏳ Surplus (${analysis.surplusAlerts.length})`,
              },
            ] as const
          ).map((btn) => (
            <button
              key={btn.id}
              onClick={() => setFilter(btn.id)}
              className={`px-3 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer border ${
                filter === btn.id
                  ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                  : 'bg-slate-950/70 text-slate-300 border-slate-800 hover:bg-slate-900'
              }`}
            >
              {btn.label}
            </button>
          ))}
        </div>
      </div>

      {/* Perishable Surplus Callout */}
      {analysis.surplusAlerts.length > 0 && (
        <div className="bg-amber-950/20 border border-amber-800/40 rounded-2xl p-3.5 space-y-1.5">
          <div className="text-xs font-bold text-amber-300 flex items-center gap-1.5">
            <span>⏳</span> Expiring Soon with Unplanned Leftovers
          </div>
          <div className="flex flex-wrap gap-2">
            {analysis.surplusAlerts.map((item) => (
              <span
                key={item.ingredientId}
                className="text-[11px] px-2.5 py-1 rounded-xl bg-amber-950/50 border border-amber-800/40 text-amber-200 font-mono"
              >
                {item.name}: {item.surplusAlert!.unplannedLeftover} {item.unit} unplanned (exp{' '}
                {item.surplusAlert!.daysUntilExpiry <= 0
                  ? 'today'
                  : `in ${item.surplusAlert!.daysUntilExpiry}d`}
                )
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Inventory Cards */}
      <SearchBar
        value={search}
        onChange={setSearch}
        placeholder="Search inventory items by name or category…"
        countLabel={`${filtered.length}/${analysis.ingredientRunways.length}`}
      />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        {filtered.map((item) => {
          const draft = draftWeights[item.ingredientId] ?? String(item.stockQuantity)
          const hasDraftChange =
            draftWeights[item.ingredientId] !== undefined &&
            Number(draftWeights[item.ingredientId]) !== item.stockQuantity

          const cardTone =
            item.status === 'wall'
              ? 'border-rose-700/50 bg-rose-950/15'
              : item.status === 'tight'
              ? 'border-amber-700/40 bg-amber-950/10'
              : 'border-slate-800/80 bg-slate-900/40'

          return (
            <div key={item.ingredientId} className={`border rounded-3xl p-4 space-y-3 shadow-md ${cardTone}`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h4 className="text-sm font-bold text-slate-100">{item.name}</h4>
                    <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-400">
                      {item.category}
                    </span>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-lg bg-slate-950 border border-slate-800 text-indigo-300">
                      {formatScalingBadge(item.ingredientId)}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1 font-mono">
                    Plan ({analysis.horizonDays}d):{' '}
                    <span className="text-slate-200">
                      {item.neededNormalHorizon} {item.unit}
                    </span>{' '}
                    normal
                    {item.neededMinHorizon !== item.neededNormalHorizon && (
                      <span className="text-slate-400">
                        {' '}
                        (min {item.neededMinHorizon} {item.unit})
                      </span>
                    )}
                  </div>
                </div>

                <span
                  className={`text-[10px] font-black uppercase px-2 py-1 rounded-xl border shrink-0 ${
                    item.status === 'wall'
                      ? 'bg-rose-950/70 text-rose-300 border-rose-700/60'
                      : item.status === 'tight'
                      ? 'bg-amber-950/60 text-amber-300 border-amber-700/50'
                      : 'bg-emerald-950/50 text-emerald-300 border-emerald-800/50'
                  }`}
                >
                  {item.status === 'wall' ? '🚨 Wall' : item.status === 'tight' ? '⚡ Tight (Min OK)' : '✓ OK'}
                </span>
              </div>

              {/* Weighing-Scale Feedback Input */}
              <div className="flex flex-wrap items-center gap-2 bg-slate-950/70 p-2.5 rounded-2xl border border-slate-850">
                <span className="text-[10px] font-bold uppercase text-slate-400">Weighed Stock:</span>
                <input
                  type="number"
                  step="any"
                  min={0}
                  value={draft}
                  onChange={(e) =>
                    setDraftWeights((prev) => ({ ...prev, [item.ingredientId]: e.target.value }))
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') saveWeighIn(item)
                  }}
                  className="w-24 text-xs font-mono font-bold px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-cyan-300 text-center focus:outline-none focus:ring-1 focus:ring-cyan-500"
                />
                <span className="text-xs font-mono text-slate-400">{item.unit}</span>

                {hasDraftChange && (
                  <button
                    type="button"
                    onClick={() => saveWeighIn(item)}
                    className="px-2.5 py-1 rounded-xl text-[11px] font-bold bg-cyan-500 hover:bg-cyan-400 text-slate-950 cursor-pointer"
                  >
                    Save
                  </button>
                )}

                <div className="flex items-center gap-1 ml-auto">
                  <button
                    type="button"
                    onClick={() => weighIngredient(item.ingredientId, roundQty(Math.max(0, item.stockQuantity - 50)))}
                    className="px-2 py-1 rounded-lg text-[10px] font-mono bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 cursor-pointer"
                    title="Subtract 50"
                  >
                    -50
                  </button>
                  <button
                    type="button"
                    onClick={() => weighIngredient(item.ingredientId, roundQty(item.stockQuantity + 100))}
                    className="px-2 py-1 rounded-lg text-[10px] font-mono bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 cursor-pointer"
                    title="Add 100"
                  >
                    +100
                  </button>
                  <button
                    type="button"
                    onClick={() => weighIngredient(item.ingredientId, 0)}
                    className="px-2 py-1 rounded-lg text-[10px] font-mono bg-rose-950/40 hover:bg-rose-900/40 border border-rose-900/40 text-rose-300 cursor-pointer"
                    title="Mark empty (0)"
                  >
                    0
                  </button>
                </div>
              </div>

              {/* Runway & Wall Details */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="font-mono text-slate-300">
                  {item.estimatedRunwayDays === null ? (
                    <span className="text-slate-500 italic">Not scheduled in planned meals</span>
                  ) : item.estimatedRunwayDays >= 30 ? (
                    <span className="text-emerald-400 font-semibold">Runway: 30+ days</span>
                  ) : (
                    <span>
                      Runway:{' '}
                      <strong className={item.status === 'wall' ? 'text-rose-300' : 'text-cyan-300'}>
                        {item.estimatedRunwayDays} day{item.estimatedRunwayDays === 1 ? '' : 's'}
                      </strong>{' '}
                      <span className="text-slate-500">
                        (normal: {item.normalCoveredDays}d)
                      </span>
                    </span>
                  )}
                </div>

                {item.lastWeighedAt && (
                  <span className="text-[10px] text-slate-500">
                    Weighed {new Date(item.lastWeighedAt).toLocaleDateString()}
                  </span>
                )}
              </div>

              {item.wallFirstHit && (
                <div className="text-[11px] bg-rose-950/40 border border-rose-800/40 text-rose-200 px-3 py-2 rounded-xl">
                  🚨 Hits wall <strong>{item.wallFirstHit.date}</strong> ({item.wallFirstHit.slotName} →{' '}
                  {item.wallFirstHit.recipeTitle}): short <strong>{item.wallFirstHit.shortfallMin} {item.unit}</strong> min
                </div>
              )}
            </div>
          )
        })}

        {filtered.length === 0 && (
          <div className="col-span-full bg-slate-900/20 border border-dashed border-slate-800 p-8 rounded-3xl text-center">
            <p className="text-xs text-slate-400">
              {ingredients.length === 0
                ? 'Add ingredients first in the Ingredients tab.'
                : 'No ingredients match the selected filter.'}
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
