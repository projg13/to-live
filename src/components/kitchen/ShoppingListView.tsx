import { useMemo, useState } from 'react'
import { useMenuStore } from '../../store/menuStore'
import SearchBar from '../SearchBar'
import { analyzeKitchenPlan } from '../../engine/kitchenEngine'

function getLocalTodayIso(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export default function ShoppingListView() {
  const {
    ingredients,
    prePrepItems,
    recipes,
    eatingSlots,
    weekPlan,
    dateOverrides,
    shoppingList,
    cookedLogs,
    setShoppingHorizon,
    toggleShoppingItem,
    addManualShoppingItem,
    toggleManualShoppingItem,
    removeManualShoppingItem,
    applyShoppingToInventory,
  } = useMenuStore()

  const [manualName, setManualName] = useState('')
  const [manualQty, setManualQty] = useState('1')
  const [manualUnit, setManualUnit] = useState('g')
  const [manualIngId, setManualIngId] = useState('')
  const [search, setSearch] = useState('')
  const [restockBanner, setRestockBanner] = useState<string | null>(null)

  const todayIso = getLocalTodayIso()
  const horizonDays = shoppingList?.horizonDays ?? 7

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
        horizonDays,
      }),
    [ingredients, prePrepItems, recipes, eatingSlots, weekPlan, dateOverrides, shoppingList, cookedLogs, todayIso, horizonDays]
  )

  const q = search.trim().toLowerCase()
  const urgentItems = analysis.shoppingItems.filter(
    (i) => i.priority === 'urgent' && (!q || `${i.name} ${i.unit}`.toLowerCase().includes(q))
  )
  const topUpItems = analysis.shoppingItems.filter(
    (i) => i.priority === 'top-up' && (!q || `${i.name} ${i.unit}`.toLowerCase().includes(q))
  )
  const filteredManualItems = (shoppingList?.manualItems ?? []).filter(
    (m) => !q || `${m.name} ${m.unit}`.toLowerCase().includes(q)
  )
  const checkedCount =
    analysis.shoppingItems.filter((i) => i.checked).length +
    (shoppingList?.manualItems ?? []).filter((m) => m.checked).length

  const handleAddManual = () => {
    const qty = Number(manualQty)
    if (!manualName.trim() || !Number.isFinite(qty) || qty <= 0) return
    addManualShoppingItem({
      name: manualName.trim(),
      quantity: qty,
      unit: manualUnit.trim() || 'pcs',
      ...(manualIngId ? { ingredientId: manualIngId } : {}),
    })
    setManualName('')
    setManualQty('1')
    setManualIngId('')
  }

  const handleRestock = () => {
    applyShoppingToInventory(todayIso)
    setRestockBanner(`Applied ${checkedCount} purchased item(s) to inventory.`)
    setTimeout(() => setRestockBanner(null), 3500)
  }

  return (
    <div className="space-y-5 animate-in fade-in duration-200">
      {/* Header & Horizon Controls */}
      <div className="bg-slate-900/60 p-4 border border-slate-800/80 rounded-3xl flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-100 flex items-center gap-1.5">
            <span>🛒</span> Shopping List ({horizonDays}-day plan minus inventory)
          </h3>
          <p className="text-xs text-slate-400">
            Urgent items clear minimum-requirement walls; top-ups restore normal dish amounts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800">
            {[3, 5, 7, 14].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setShoppingHorizon(d)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                  horizonDays === d
                    ? 'bg-cyan-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {d}d
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={checkedCount === 0}
            onClick={handleRestock}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
              checkedCount > 0
                ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-md active:scale-95'
                : 'bg-slate-800 text-slate-500 cursor-not-allowed'
            }`}
          >
            ✅ Apply Checked to Inventory ({checkedCount})
          </button>
        </div>
      </div>

      {restockBanner && (
        <div className="bg-emerald-950/40 border border-emerald-700/50 text-emerald-300 text-xs px-4 py-2.5 rounded-2xl">
          {restockBanner}
        </div>
      )}

      {/* Urgent Wall-Clearing Items */}
      <SearchBar
        value={search}
        onChange={setSearch}
        placeholder="Search shopping items…"
        countLabel={`${urgentItems.length + topUpItems.length + filteredManualItems.length}/${analysis.shoppingItems.length + (shoppingList?.manualItems ?? []).length}`}
      />
      <div className="bg-slate-900/40 border border-slate-800/80 rounded-3xl p-4 space-y-3">
        <div className="flex items-center justify-between border-b border-slate-800 pb-2">
          <h4 className="text-xs font-black uppercase tracking-wider text-rose-300 flex items-center gap-1.5">
            <span>🚨</span> Must Buy (Minimum Wall Shortfalls)
          </h4>
          <span className="text-[11px] font-mono text-rose-300 font-bold">{urgentItems.length}</span>
        </div>

        {urgentItems.length === 0 ? (
          <p className="text-xs text-slate-500 italic py-2">
            No minimum shortfalls over the next {horizonDays} days.
          </p>
        ) : (
          <div className="space-y-2">
            {urgentItems.map((item) => (
              <div
                key={item.key}
                className={`flex flex-wrap items-center justify-between gap-3 p-3 rounded-2xl border ${
                  item.checked
                    ? 'bg-emerald-950/20 border-emerald-800/40'
                    : 'bg-rose-950/15 border-rose-800/40'
                }`}
              >
                <label className="flex items-center gap-2.5 cursor-pointer flex-1 min-w-[200px]">
                  <input
                    type="checkbox"
                    checked={item.checked}
                    onChange={(e) => toggleShoppingItem(item.key, e.target.checked, item.boughtQty)}
                    className="w-4 h-4 accent-emerald-500 cursor-pointer"
                  />
                  <div>
                    <div className={`text-xs font-bold ${item.checked ? 'line-through text-slate-400' : 'text-slate-100'}`}>
                      {item.name}
                    </div>
                    <div className="text-[11px] font-mono text-slate-400">
                      Stock: {item.stockQuantity} {item.unit} · Min short:{' '}
                      <strong className="text-rose-300">+{item.toBuyMin}</strong> · Normal short:{' '}
                      <strong className="text-cyan-300">+{item.toBuyNormal} {item.unit}</strong>
                    </div>
                  </div>
                </label>

                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] font-bold uppercase text-slate-400">Bought:</span>
                  <input
                    type="number"
                    step="any"
                    min={0}
                    value={item.boughtQty ?? item.toBuyNormal}
                    onChange={(e) => {
                      const val = Number(e.target.value)
                      toggleShoppingItem(item.key, item.checked, Number.isFinite(val) ? val : item.toBuyNormal)
                    }}
                    className="w-20 text-xs font-mono px-2 py-1 rounded-lg bg-slate-950 border border-slate-700 text-cyan-300 text-center"
                  />
                  <span className="text-xs font-mono text-slate-400">{item.unit}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Optional Normal Top-Ups */}
      {topUpItems.length > 0 && (
        <div className="bg-slate-900/40 border border-slate-800/80 rounded-3xl p-4 space-y-3">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2">
            <h4 className="text-xs font-black uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
              <span>⚡</span> Normal Top-Ups (Minimum Already Covered)
            </h4>
            <span className="text-[11px] font-mono text-amber-300 font-bold">{topUpItems.length}</span>
          </div>

          <div className="space-y-2">
            {topUpItems.map((item) => (
              <div
                key={item.key}
                className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-2xl border bg-slate-950/60 border-slate-850"
              >
                <label className="flex items-center gap-2.5 cursor-pointer flex-1 min-w-[200px]">
                  <input
                    type="checkbox"
                    checked={item.checked}
                    onChange={(e) => toggleShoppingItem(item.key, e.target.checked, item.boughtQty)}
                    className="w-4 h-4 accent-emerald-500 cursor-pointer"
                  />
                  <div>
                    <div className={`text-xs font-bold ${item.checked ? 'line-through text-slate-400' : 'text-slate-100'}`}>
                      {item.name}
                    </div>
                    <div className="text-[11px] font-mono text-slate-400">
                      Stock: {item.stockQuantity} {item.unit} · Top-up for normal:{' '}
                      <strong className="text-amber-300">+{item.toBuyNormal} {item.unit}</strong>
                    </div>
                  </div>
                </label>

                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] font-bold uppercase text-slate-400">Bought:</span>
                  <input
                    type="number"
                    step="any"
                    min={0}
                    value={item.boughtQty ?? item.toBuyNormal}
                    onChange={(e) => {
                      const val = Number(e.target.value)
                      toggleShoppingItem(item.key, item.checked, Number.isFinite(val) ? val : item.toBuyNormal)
                    }}
                    className="w-20 text-xs font-mono px-2 py-1 rounded-lg bg-slate-950 border border-slate-700 text-cyan-300 text-center"
                  />
                  <span className="text-xs font-mono text-slate-400">{item.unit}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Manual Extra Shopping Items */}
      <div className="bg-slate-900/40 border border-slate-800/80 rounded-3xl p-4 space-y-3">
        <h4 className="text-xs font-black uppercase tracking-wider text-slate-300 border-b border-slate-800 pb-2">
          📝 Extra / Manual Shopping Items
        </h4>

        <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
          <input
            type="text"
            value={manualName}
            onChange={(e) => setManualName(e.target.value)}
            placeholder="Item name (e.g. Soap, Paneer)"
            className="sm:col-span-2 text-xs px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none"
          />
          <input
            type="number"
            step="any"
            value={manualQty}
            onChange={(e) => setManualQty(e.target.value)}
            placeholder="Qty"
            className="text-xs px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 font-mono focus:outline-none"
          />
          <input
            type="text"
            value={manualUnit}
            onChange={(e) => setManualUnit(e.target.value)}
            placeholder="g / ml / pcs"
            className="text-xs px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none"
          />
          <button
            type="button"
            onClick={handleAddManual}
            className="px-3 py-2 rounded-xl text-xs font-bold bg-cyan-500 hover:bg-cyan-400 text-slate-950 cursor-pointer"
          >
            + Add Item
          </button>
        </div>

        <select
          value={manualIngId}
          onChange={(e) => {
            const id = e.target.value
            setManualIngId(id)
            const matched = ingredients.find((i) => i.id === id)
            if (matched) {
              if (!manualName.trim()) setManualName(matched.name)
              setManualUnit(matched.unit)
            }
          }}
          className="text-xs px-3 py-1.5 w-full bg-slate-950 border border-slate-800 rounded-xl text-slate-400 cursor-pointer"
        >
          <option value="">Optional: link to an Ingredient so Restock adds to inventory…</option>
          {ingredients.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name} ({i.unit})
            </option>
          ))}
        </select>

        {filteredManualItems.length > 0 && (
          <div className="space-y-1.5 pt-1">
            {filteredManualItems.map((m) => (
              <div
                key={m.id}
                className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950/70 border border-slate-850"
              >
                <label className="flex items-center gap-2 cursor-pointer flex-1">
                  <input
                    type="checkbox"
                    checked={m.checked}
                    onChange={() => toggleManualShoppingItem(m.id)}
                    className="w-4 h-4 accent-emerald-500 cursor-pointer"
                  />
                  <span className={`text-xs font-semibold ${m.checked ? 'line-through text-slate-500' : 'text-slate-200'}`}>
                    {m.name}
                  </span>
                  <span className="text-[11px] font-mono text-cyan-400">
                    {m.quantity} {m.unit}
                  </span>
                </label>
                <button
                  type="button"
                  onClick={() => removeManualShoppingItem(m.id)}
                  className="text-xs text-slate-500 hover:text-rose-400 cursor-pointer px-1.5"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
