import { useMemo, useState } from 'react'
import { useMenuStore, DEFAULT_EATING_SLOTS } from '../store/menuStore'
import SearchBar from './SearchBar'
import type {
  Ingredient,
  IngredientScaleMode,
  IngredientScalingRule,
  PrePrepItem,
  Recipe,
  RecipeIngredient,
  EatingSlot,
} from '../types/menu'
import { getSlotDishes, getSlotRecipeIds } from '../types/menu'
import {
  analyzeKitchenPlan,
  computeScaleMultiplier,
  dateStrToMenuDayIndex,
  resolveEffectiveScalingRule,
  resolveSlotForDayPlan,
  roundQty,
} from '../engine/kitchenEngine'
import InventoryView from './kitchen/InventoryView'
import ShoppingListView from './kitchen/ShoppingListView'

function getLocalTodayIso(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

// --- Custom SVGs for a polished look ---
const PlusIcon = () => (
  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
  </svg>
)

const TrashIcon = () => (
  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
  </svg>
)

const ShuffleIcon = () => (
  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M4 4h16M4 20h16M16 4l4 4-4 4M8 20l-4-4 4-4" />
  </svg>
)

const ClockIcon = () => (
  <svg className="w-3 h-3 inline-block" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
  </svg>
)

const FireIcon = () => (
  <svg className="w-3.5 h-3.5 inline-block text-amber-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M17.657 18.657A8 8 0 016.343 7.343S7 9 9 10c0-2 .5-5 2.986-7C14 5 16.09 5.777 17.656 7.343A7.975 7.975 0 0120 13a7.975 7.975 0 01-2.343 5.657z" />
  </svg>
)

// Helper to get eating slots sorted in ascending order by scheduled time
function getSortedEatingSlots(slots?: EatingSlot[]): EatingSlot[] {
  const raw = slots && slots.length > 0 ? slots : DEFAULT_EATING_SLOTS
  return [...raw].sort((a, b) => {
    const timeA = a.scheduledTime || '99:99'
    const timeB = b.scheduledTime || '99:99'
    return timeA.localeCompare(timeB)
  })
}

const menuSubTabs = [
  { id: 'planner', label: 'Day Planner', icon: '📅' },
  { id: 'inventory', label: 'Inventory', icon: '📦' },
  { id: 'shopping', label: 'Shopping List', icon: '🛒' },
  { id: 'templates', label: 'Day Templates', icon: '🗂️' },
  { id: 'recipes', label: 'Recipes', icon: '🍲' },
  { id: 'ingredients', label: 'Ingredients', icon: '🥬' },
  { id: 'preprep', label: 'Pre-Prep', icon: '🔪' },
  { id: 'slots', label: 'Eating Slots', icon: '⚙️' },
] as const

type MenuSubTab = (typeof menuSubTabs)[number]['id']

export default function MenuPanel() {
  const [subTab, setSubTab] = useState<MenuSubTab>('planner')
  const {
    ingredients,
    prePrepItems,
    recipes,
    eatingSlots,
    weekPlan,
    dateOverrides,
    shoppingList,
    cookedLogs,
  } = useMenuStore()

  const todayIso = getLocalTodayIso()
  const wallCount = useMemo(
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
      }).wallWarnings.length,
    [ingredients, prePrepItems, recipes, eatingSlots, weekPlan, dateOverrides, shoppingList, cookedLogs, todayIso]
  )

  return (
    <div className="space-y-4">
      {/* Mobile Scrollable Horizontal Bar (Single row, never wraps) */}
      <div className="md:hidden flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar p-1.5 bg-slate-950/80 rounded-2xl border border-slate-850">
        {menuSubTabs.map((t) => {
          const isActive = subTab === t.id
          return (
            <button
              key={t.id}
              onClick={() => setSubTab(t.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1.5 shrink-0 cursor-pointer active:scale-95 ${
                isActive
                  ? 'bg-cyan-500 text-slate-950 shadow-md shadow-cyan-950/40'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900/60'
              }`}
            >
              <span>{t.icon}</span>
              <span>{t.label}</span>
              {wallCount > 0 && (t.id === 'inventory' || t.id === 'shopping') && (
                <span className="px-1.5 py-0.2 rounded-full text-[9px] font-black bg-rose-500 text-white">
                  {wallCount}
                </span>
              )}
            </button>
          )
        })}
      </div>

      {/* Desktop 2-Column Sidebar Layout */}
      <div className="md:grid md:grid-cols-[200px_1fr] gap-6 items-start">
        {/* Left Side-Tab Navigation */}
        <aside className="hidden md:flex flex-col gap-1.5 bg-slate-900/60 backdrop-blur-md border border-slate-800/80 rounded-3xl p-3.5 sticky top-20 shadow-lg shadow-slate-950/20">
          <div className="px-2.5 py-1 mb-1">
            <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">
              Menu Sections
            </span>
          </div>
          {menuSubTabs.map((t) => {
            const isActive = subTab === t.id
            return (
              <button
                key={t.id}
                onClick={() => setSubTab(t.id)}
                className={`w-full text-left px-3 py-2.5 rounded-xl text-xs font-bold transition-all flex items-center gap-2.5 cursor-pointer relative ${
                  isActive
                    ? 'bg-cyan-950/50 text-cyan-300 border border-cyan-800/50 shadow-sm shadow-cyan-950/30'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-850/50'
                }`}
              >
                <span className="text-sm">{t.icon}</span>
                <span className="truncate">{t.label}</span>
                {wallCount > 0 && (t.id === 'inventory' || t.id === 'shopping') && (
                  <span className="px-1.5 py-0.5 rounded-full text-[9px] font-black bg-rose-500/90 text-white ml-auto">
                    {wallCount}
                  </span>
                )}
                {isActive && (
                  <span className={`w-1.5 h-1.5 rounded-full bg-cyan-400 shadow-[0_0_6px_rgba(34,211,238,0.8)] ${wallCount > 0 && (t.id === 'inventory' || t.id === 'shopping') ? '' : 'ml-auto'}`} />
                )}
              </button>
            )
          })}
        </aside>

        {/* Main Content Area */}
        <div className="min-w-0">
          {subTab === 'planner' && <WeeklyPlannerView />}
          {subTab === 'inventory' && <InventoryView />}
          {subTab === 'shopping' && <ShoppingListView />}
          {subTab === 'templates' && <DayTemplatesView />}
          {subTab === 'recipes' && <RecipesView />}
          {subTab === 'ingredients' && <IngredientsView />}
          {subTab === 'preprep' && <PrePrepView />}
          {subTab === 'slots' && <EatingSlotsView />}
        </div>
      </div>
    </div>
  )
}

/* =========================================================================
   1. DAY PLANNER VIEW, MULTI-RECIPE SLOTS & CALORIES
   ========================================================================= */
function WeeklyPlannerView() {
  const {
    weekPlan,
    dateOverrides,
    shoppingList,
    cookedLogs,
    recipes,
    ingredients,
    prePrepItems,
    eatingSlots,
    dayMenuTemplates,
    addSlotRecipe,
    removeSlotRecipe,
    setSlotPeopleCount,
    clearDateOverride,
    markMealCooked,
    saveDayAsTemplate,
    applyTemplateToDay,
    randomizeWeekPlan,
    clearDayPlan,
    clearWeekPlan,
  } = useMenuStore()

  const todayIso = getLocalTodayIso()
  const [selectedDayIndex, setSelectedDayIndex] = useState<number>(() => dateStrToMenuDayIndex(todayIso))
  const [overrideDate, setOverrideDate] = useState<string>('')
  const [showSaveModal, setShowSaveModal] = useState(false)
  const [templateNameInput, setTemplateNameInput] = useState('')
  const [confirmClearDay, setConfirmClearDay] = useState(false)
  const [confirmClearWeek, setConfirmClearWeek] = useState(false)

  const activeSlots = getSortedEatingSlots(eatingSlots)
  const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
  const activeDayIndex = overrideDate ? dateStrToMenuDayIndex(overrideDate) : selectedDayIndex
  const hasDateOverride = Boolean(overrideDate && dateOverrides?.[overrideDate])
  const selectedDayPlan =
    (overrideDate ? dateOverrides?.[overrideDate] : undefined) ||
    weekPlan[activeDayIndex] || {
      dayIndex: activeDayIndex,
      dayName: DAY_NAMES[activeDayIndex],
      slots: {},
    }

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

  // Helper to resolve slot data from day plan
  const getSlotAssignment = (slotId: string) => resolveSlotForDayPlan(selectedDayPlan, slotId) || {}

  // Calculate Total Daily Calorie Consumption for selected day
  const calculateDailyCalories = () => {
    let total = 0
    activeSlots.forEach((slot) => {
      const assignment = getSlotAssignment(slot.id)
      const recipeIds = getSlotRecipeIds(assignment)
      recipeIds.forEach((rid) => {
        const recipe = recipes.find((r) => r.id === rid)
        if (recipe?.calories) {
          total += recipe.calories
        }
      })
    })
    return total
  }

  // Calculate scaled Grocery / Raw Ingredients requirement for the horizon
  const getAggregatedIngredients = () => {
    const totals: Record<string, { normal: number; min: number }> = {}
    for (const r of analysis.ingredientRunways) {
      if (r.neededNormalHorizon > 0 || r.neededMinHorizon > 0) {
        totals[r.ingredientId] = { normal: r.neededNormalHorizon, min: r.neededMinHorizon }
      }
    }
    return totals
  }

  // Calculate aggregated Pre-Prep requirement for the week
  const getAggregatedPrePrep = () => {
    const totals: Record<string, number> = {}
    Object.values(weekPlan).forEach((dayPlan) => {
      activeSlots.forEach((slot) => {
        const assignment = dayPlan.slots?.[slot.id] || (dayPlan as any)[slot.id]
        const recipeIds = getSlotRecipeIds(assignment)
        recipeIds.forEach((rid) => {
          const recipe = recipes.find((r) => r.id === rid)
          if (recipe && recipe.prePrepItems) {
            recipe.prePrepItems.forEach((pp) => {
              totals[pp.prePrepId] = (totals[pp.prePrepId] || 0) + pp.quantity
            })
          }
        })
      })
    })
    return totals
  }

  const dailyCalories = calculateDailyCalories()
  const ingredientTotals = getAggregatedIngredients()
  const prePrepTotals = getAggregatedPrePrep()

  return (
    <div className="space-y-5 animate-in fade-in duration-200">
      {/* Top Header & Calorie Total Counter */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900/60 backdrop-blur-md p-4 border border-slate-800/80 rounded-3xl shadow-lg">
        <div>
          <h3 className="text-base font-black text-slate-100 flex items-center gap-2">
            <span>📅</span> Menu Planner: <span className="text-cyan-400 font-extrabold">{DAY_NAMES[selectedDayIndex]}</span>
          </h3>
          <p className="text-xs text-slate-400">
            Assign recipes to eating slots, track calories, and manage groceries.
          </p>
        </div>

        {/* Daily Calorie Banner & Actions */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="bg-slate-950 px-3.5 py-1.5 rounded-2xl border border-amber-500/30 flex items-center gap-2 shadow-inner">
            <FireIcon />
            <div className="text-left">
              <span className="text-[9px] font-bold uppercase tracking-wider text-slate-400 block leading-tight">
                Daily Calories
              </span>
              <span className="text-sm font-black text-amber-400 font-mono">
                {dailyCalories > 0 ? `${dailyCalories} kcal` : '0 kcal'}
              </span>
            </div>
          </div>

          {/* Apply Template Dropdown */}
          {dayMenuTemplates && dayMenuTemplates.length > 0 && (
            <select
              value=""
              onChange={(e) => {
                if (e.target.value) {
                  applyTemplateToDay(selectedDayIndex, e.target.value)
                }
              }}
              className="text-xs px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-cyan-400 font-bold focus:outline-none cursor-pointer"
            >
              <option value="">📋 Template…</option>
              {dayMenuTemplates.map((t) => (
                <option key={t.id} value={t.id}>
                  Load "{t.name}"
                </option>
              ))}
            </select>
          )}

          {/* Save Day as Template Button */}
          <button
            onClick={() => {
              setTemplateNameInput(`${DAY_NAMES[selectedDayIndex]} Menu`)
              setShowSaveModal(true)
            }}
            className="px-3 py-2 rounded-xl text-xs font-bold bg-slate-950 hover:bg-slate-900 text-cyan-400 border border-cyan-800/40 transition-all cursor-pointer active:scale-95 flex items-center gap-1.5"
            title="Save today's meal plan as a reusable template"
          >
            <span>💾</span> Save Template
          </button>

          {/* Randomize Week */}
          <button
            onClick={() => randomizeWeekPlan()}
            className="flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-purple-500 via-indigo-500 to-cyan-500 hover:from-purple-600 hover:to-cyan-600 text-white shadow-md shadow-indigo-950/40 transition-all active:scale-95 cursor-pointer"
            title="Randomize meals for the entire week"
          >
            <ShuffleIcon /> Randomize
          </button>

          {/* Clear Day Button with Confirmation */}
          {confirmClearDay ? (
            <div className="flex items-center gap-1 animate-in fade-in duration-150">
              <span className="text-[10px] font-bold text-rose-400 uppercase">Clear {DAY_NAMES[selectedDayIndex]}?</span>
              <button
                onClick={() => {
                  clearDayPlan(selectedDayIndex)
                  setConfirmClearDay(false)
                }}
                className="px-2.5 py-1.5 rounded-lg text-[10px] font-black bg-rose-500 text-white hover:bg-rose-600 active:scale-95 cursor-pointer"
              >
                Yes
              </button>
              <button
                onClick={() => setConfirmClearDay(false)}
                className="px-2.5 py-1.5 rounded-lg text-[10px] font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700 cursor-pointer"
              >
                No
              </button>
            </div>
          ) : (
            <button
              onClick={() => setConfirmClearDay(true)}
              className="px-3 py-2 rounded-xl text-xs font-semibold bg-slate-950 hover:bg-rose-950/30 text-slate-400 hover:text-rose-400 border border-slate-800 hover:border-rose-900/40 transition-all cursor-pointer"
              title="Clear today's planned meals only"
            >
              Clear Day
            </button>
          )}

          {/* Clear Full Week Button */}
          {confirmClearWeek ? (
            <div className="flex items-center gap-1 animate-in fade-in duration-150">
              <span className="text-[10px] font-bold text-rose-400 uppercase">Clear all 7 days?</span>
              <button
                onClick={() => {
                  clearWeekPlan()
                  setConfirmClearWeek(false)
                }}
                className="px-2.5 py-1.5 rounded-lg text-[10px] font-black bg-rose-500 text-white hover:bg-rose-600 active:scale-95 cursor-pointer"
              >
                Yes
              </button>
              <button
                onClick={() => setConfirmClearWeek(false)}
                className="px-2.5 py-1.5 rounded-lg text-[10px] font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700 cursor-pointer"
              >
                No
              </button>
            </div>
          ) : (
            <button
              onClick={() => setConfirmClearWeek(true)}
              className="p-2 rounded-xl text-xs text-slate-500 hover:text-slate-300 bg-slate-950 border border-slate-850 hover:border-slate-750 transition-all cursor-pointer"
              title="Clear full week's menu"
            >
              <TrashIcon />
            </button>
          )}
        </div>
      </div>

      {/* Save Day Template Modal */}
      {showSaveModal && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 md:p-6 max-w-md w-full space-y-4 shadow-2xl">
            <h3 className="text-base font-bold text-slate-100 flex items-center gap-2">
              💾 Save {DAY_NAMES[selectedDayIndex]}'s Menu as Template
            </h3>
            <p className="text-xs text-slate-400">
              Save all assigned recipes for {DAY_NAMES[selectedDayIndex]} so you can quickly apply them to any day anytime.
            </p>

            <div>
              <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">
                Template Name
              </label>
              <input
                type="text"
                value={templateNameInput}
                onChange={(e) => setTemplateNameInput(e.target.value)}
                placeholder="e.g. High Protein Day, Keto Weekend"
                className="text-xs px-3.5 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:ring-2 focus:ring-cyan-500/20 focus:outline-none"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setShowSaveModal(false)}
                className="px-4 py-1.5 text-xs font-semibold bg-slate-950 text-slate-400 border border-slate-800 rounded-xl cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (templateNameInput.trim()) {
                    saveDayAsTemplate(selectedDayIndex, templateNameInput.trim())
                    setShowSaveModal(false)
                  }
                }}
                className="px-5 py-1.5 text-xs font-bold bg-cyan-500 text-slate-950 rounded-xl shadow-md active:scale-95 cursor-pointer"
              >
                Save Template
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sleek Day Selector Strip (Single non-wrapping bar) */}
      <div className="flex items-center justify-between bg-slate-950/80 p-1.5 rounded-2xl border border-slate-850 overflow-x-auto no-scrollbar gap-1">
        {DAY_NAMES.map((dayName, idx) => {
          const isSelected = selectedDayIndex === idx
          const dPlan = weekPlan[idx]
          const hasAssigned =
            dPlan &&
            activeSlots.some((s) => {
              const slotData = dPlan.slots?.[s.id] || (dPlan as any)[s.id]
              const rIds = getSlotRecipeIds(slotData)
              return rIds.length > 0
            })

          return (
            <button
              key={idx}
              onClick={() => {
                setOverrideDate('')
                setSelectedDayIndex(idx)
              }}
              className={`flex-1 min-w-[90px] py-2 px-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer text-center relative active:scale-95 ${
                !overrideDate && isSelected
                  ? 'bg-slate-900 text-cyan-400 border border-slate-800 shadow-md shadow-cyan-950/40'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900/40'
              }`}
            >
              <span>{dayName}</span>
              {hasAssigned && (
                <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 absolute top-1.5 right-2" title="Meals Planned" />
              )}
            </button>
          )
        })}
      </div>

      {/* Date Override & Wall Warning Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900/30 border border-slate-800/80 px-4 py-2.5 rounded-2xl">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            One-Off Date Override:
          </span>
          <input
            type="date"
            value={overrideDate}
            onChange={(e) => setOverrideDate(e.target.value)}
            className="text-xs px-2.5 py-1 rounded-xl bg-slate-950 border border-slate-800 text-cyan-300 font-mono"
          />
          <button
            type="button"
            onClick={() => setOverrideDate(todayIso)}
            className="text-[11px] px-2.5 py-1 rounded-xl bg-slate-950 hover:bg-slate-900 border border-slate-800 text-cyan-400 font-semibold cursor-pointer"
          >
            Today ({todayIso})
          </button>
          {overrideDate && (
            <button
              type="button"
              onClick={() => {
                if (hasDateOverride) clearDateOverride(overrideDate)
                setOverrideDate('')
              }}
              className="text-[11px] px-2.5 py-1 rounded-xl bg-rose-950/30 hover:bg-rose-900/40 border border-rose-800/40 text-rose-300 font-semibold cursor-pointer"
            >
              {hasDateOverride ? 'Revert Override to Weekday' : 'Exit Date View'}
            </button>
          )}
        </div>

        <div className="text-[11px]">
          {analysis.wallWarnings.length > 0 ? (
            <span className="font-bold text-rose-300">
              🚨 {analysis.wallWarnings.length} dish{analysis.wallWarnings.length === 1 ? '' : 'es'} hitting a grocery wall in next {analysis.horizonDays}d
            </span>
          ) : analysis.tightDishesCount > 0 ? (
            <span className="font-semibold text-amber-300">
              ⚡ {analysis.tightDishesCount} dish{analysis.tightDishesCount === 1 ? '' : 'es'} below Normal (Minimum OK — no wall)
            </span>
          ) : (
            <span className="font-semibold text-emerald-400">
              ✓ Inventory covers normal plan ({analysis.horizonDays}d)
            </span>
          )}
        </div>
      </div>

      {analysis.wallWarnings.length > 0 && (
        <div className="bg-rose-950/25 border border-rose-800/50 rounded-2xl p-3.5 space-y-1.5">
          <div className="text-xs font-bold text-rose-300">
            🚨 Grocery Wall Warnings (Minimum Condition Not Met)
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
            {analysis.wallWarnings.slice(0, 6).map((w, idx) => (
              <div key={idx} className="text-[11px] bg-slate-950/70 border border-rose-900/40 rounded-xl px-3 py-1.5 text-rose-200">
                <strong>{w.date}</strong> · {w.slotName} → <strong>{w.recipeTitle}</strong> ({w.peopleCount}p):{' '}
                {w.shortages.map((s) => `${s.ingredientName} short ${s.shortfallMin}${s.unit} min`).join(', ')}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Dynamic Single-Day Multi-Recipe Eating Slot Cards Panel */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {activeSlots.map((slot) => {
          const assignment = getSlotAssignment(slot.id)
          const dishes = getSlotDishes(assignment)
          const recipeIds = dishes.map((d) => d.recipeId)
          const slotRecipes = recipeIds.map((id) => recipes.find((r) => r.id === id)).filter(Boolean) as Recipe[]
          const groupRecipes = recipes.filter((r) => r.mealGroup === slot.id)
          const slotPeople = assignment?.peopleCount && assignment.peopleCount > 0 ? assignment.peopleCount : 1
          const slotScaleOverride = assignment?.scaleFactorOverride
          const slotTarget = overrideDate ? { date: overrideDate } : { dayIndex: activeDayIndex }
          const cookDate = overrideDate || (activeDayIndex === dateStrToMenuDayIndex(todayIso) ? todayIso : '')
          const alreadyCookedToday = Boolean(
            cookDate && cookedLogs?.some((l) => l.date === cookDate && l.slotId === slot.id)
          )

          // Calculate slot total calories (scaled by people count)
          const slotCalories = slotRecipes.reduce((sum, r) => sum + Math.round((r.calories || 0) * slotPeople), 0)

          return (
            <div
              key={slot.id}
              className="bg-slate-900/40 backdrop-blur-md border border-slate-800/80 p-4 rounded-3xl space-y-3.5 shadow-lg flex flex-col justify-between"
            >
              {/* Header with Slot Name, People Count, Time, and Calories */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2">
                <h4 className="text-sm font-extrabold tracking-wide text-slate-100 flex items-center gap-2">
                  <span>{slot.icon || '🍱'}</span>
                  <span>{slot.name}</span>
                </h4>

                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                  <div className="flex items-center bg-slate-950 border border-slate-800 rounded-lg overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setSlotPeopleCount(slotTarget, slot.id, Math.max(1, slotPeople - 1))}
                      className="px-1.5 py-0.5 text-slate-400 hover:text-cyan-300 cursor-pointer"
                    >
                      -
                    </button>
                    <span className="px-1.5 text-cyan-300 font-bold" title="People eating this slot">
                      👥 {slotPeople}
                    </span>
                    <button
                      type="button"
                      onClick={() => setSlotPeopleCount(slotTarget, slot.id, slotPeople + 1)}
                      className="px-1.5 py-0.5 text-slate-400 hover:text-cyan-300 cursor-pointer"
                    >
                      +
                    </button>
                  </div>

                  <input
                    type="number"
                    step="0.1"
                    min={0.1}
                    value={slotScaleOverride ?? ''}
                    onChange={(e) => {
                      const v = e.target.value
                      setSlotPeopleCount(
                        slotTarget,
                        slot.id,
                        slotPeople,
                        v === '' ? null : Number(v)
                      )
                    }}
                    placeholder="Scale ×"
                    title="Optional explicit multiplier override for this slot"
                    className="w-16 px-1.5 py-0.5 rounded-lg bg-slate-950 border border-slate-800 text-indigo-300 text-center"
                  />

                  {cookDate && slotRecipes.length > 0 && (
                    <button
                      type="button"
                      onClick={() => markMealCooked({ date: cookDate, slotId: slot.id })}
                      className={`px-2 py-0.5 rounded-lg border font-bold cursor-pointer ${
                        alreadyCookedToday
                          ? 'bg-emerald-950/60 border-emerald-700/50 text-emerald-300'
                          : 'bg-slate-950 hover:bg-emerald-950/40 border-slate-800 text-slate-300 hover:text-emerald-300'
                      }`}
                      title="Mark cooked and deduct scaled ingredients from inventory"
                    >
                      {alreadyCookedToday ? '✓ Cooked' : '🍳 Cooked'}
                    </button>
                  )}

                  {slot.scheduledTime && (
                    <span className="px-2 py-0.5 rounded-lg bg-slate-950 border border-slate-800 text-cyan-400 font-bold flex items-center gap-1">
                      <ClockIcon /> {slot.scheduledTime}
                    </span>
                  )}
                  {slotCalories > 0 && (
                    <span className="px-2 py-0.5 rounded-lg bg-amber-950/60 border border-amber-900/40 text-amber-400 font-bold flex items-center gap-1">
                      <FireIcon /> {slotCalories} kcal
                    </span>
                  )}
                </div>
              </div>

              {/* Multi-Recipe Pills List */}
              {slotRecipes.length > 0 && (
                <div className="space-y-2">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                    Assigned Dishes ({slotRecipes.length}):
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {slotRecipes.map((recipe) => {
                      const dishEval = analysis.dishEvaluations.find(
                        (e) =>
                          e.slotId === slot.id &&
                          e.recipeId === recipe.id &&
                          (overrideDate ? e.date === overrideDate : e.dayOffset === 0 || e.date >= todayIso)
                      )
                      return (
                        <div
                          key={recipe.id}
                          className={`flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-950 border text-xs font-semibold text-slate-100 shadow-inner ${
                            dishEval?.status === 'wall'
                              ? 'border-rose-700/70'
                              : dishEval?.status === 'tight'
                              ? 'border-amber-700/50'
                              : 'border-slate-800'
                          }`}
                        >
                          <span>{recipe.title}</span>
                          {dishEval?.status === 'wall' && <span className="text-[10px] text-rose-400">🚨</span>}
                          {dishEval?.status === 'tight' && <span className="text-[10px] text-amber-400">⚡</span>}
                          <button
                            type="button"
                            onClick={() => removeSlotRecipe(activeDayIndex, slot.id, recipe.id, overrideDate || undefined)}
                            className="text-slate-500 hover:text-rose-400 ml-1 cursor-pointer font-bold transition-colors"
                            title="Remove from slot"
                          >
                            ✕
                          </button>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* + Add Recipe to Slot Dropdown */}
              <div className="space-y-1">
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                  + Add Recipe to Slot:
                </label>
                <select
                  value=""
                  onChange={(e) => {
                    if (e.target.value) {
                      addSlotRecipe(activeDayIndex, slot.id, e.target.value, overrideDate || undefined)
                    }
                  }}
                  className="text-xs px-3 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:ring-2 focus:ring-cyan-500/20 focus:outline-none cursor-pointer"
                >
                  <option value="">-- Add another dish to {slot.name} --</option>
                  {groupRecipes
                    .filter((r) => !recipeIds.includes(r.id))
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        + {r.title} {r.calories ? `(${r.calories} kcal)` : ''}
                      </option>
                    ))}
                  {recipes
                    .filter((r) => r.mealGroup !== slot.id && !recipeIds.includes(r.id))
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        + {r.title} ({r.mealGroup}) {r.calories ? `(${r.calories} kcal)` : ''}
                      </option>
                    ))}
                </select>
              </div>

              {/* Multi-Recipe Ingredients & Pre-Prep Combined Breakdown (Scaled) */}
              {slotRecipes.length > 0 ? (
                <div className="bg-slate-950/80 border border-slate-850 p-3 rounded-2xl space-y-2 text-xs">
                  {(() => {
                    const slotIngs: Record<string, { normal: number; min: number }> = {}
                    dishes.forEach((dish) => {
                      const r = recipes.find((rc) => rc.id === dish.recipeId)
                      if (!r) return
                      const p = dish.peopleCount && dish.peopleCount > 0 ? dish.peopleCount : slotPeople
                      r.ingredients.forEach((ingRef) => {
                        const ing = ingredients.find((i) => i.id === ingRef.ingredientId)
                        const rule = resolveEffectiveScalingRule(ingRef, ing)
                        const mult = computeScaleMultiplier(p, rule, dish.scaleFactorOverride ?? slotScaleOverride)
                        const n = roundQty(ingRef.quantity * mult)
                        const m = roundQty((ingRef.minQuantity ?? ingRef.quantity) * mult)
                        const prev = slotIngs[ingRef.ingredientId] ?? { normal: 0, min: 0 }
                        slotIngs[ingRef.ingredientId] = {
                          normal: roundQty(prev.normal + n),
                          min: roundQty(prev.min + m),
                        }
                      })
                    })
                    const entries = Object.entries(slotIngs)
                    if (entries.length === 0) return null

                    return (
                      <div>
                        <span className="text-[10px] font-bold uppercase text-slate-400 block mb-1">
                          Scaled Ingredients ({slotPeople}p{slotScaleOverride ? ` · ${slotScaleOverride}×` : ''}):
                        </span>
                        <div className="flex flex-wrap gap-1">
                          {entries.map(([ingId, qty], idx) => {
                            const ing = ingredients.find((i) => i.id === ingId)
                            const stock = ing?.stockQuantity ?? 0
                            const statusCls =
                              stock < qty.min
                                ? 'border-rose-700/60 text-rose-300 bg-rose-950/30'
                                : stock < qty.normal
                                ? 'border-amber-700/50 text-amber-300 bg-amber-950/20'
                                : 'border-slate-800 text-slate-300 bg-slate-900'
                            return (
                              <span key={idx} className={`text-[10px] font-mono px-2 py-0.5 rounded-lg border ${statusCls}`}>
                                {ing?.name ?? 'Item'}: {qty.normal}
                                {qty.min !== qty.normal ? ` (min ${qty.min})` : ''} {ing?.unit ?? ''}
                              </span>
                            )
                          })}
                        </div>
                      </div>
                    )
                  })()}

                  {/* Aggregated Pre-Prep for this Slot */}
                  {(() => {
                    const slotPreps: Record<string, number> = {}
                    slotRecipes.forEach((r) => {
                      r.prePrepItems?.forEach((pp) => {
                        slotPreps[pp.prePrepId] = (slotPreps[pp.prePrepId] || 0) + pp.quantity
                      })
                    })
                    const entries = Object.entries(slotPreps)
                    if (entries.length === 0) return null

                    return (
                      <div className="pt-1.5 border-t border-slate-850/80">
                        <span className="text-[10px] font-bold uppercase text-purple-400 block mb-1">Batch Pre-Prep:</span>
                        <div className="flex flex-wrap gap-1">
                          {entries.map(([ppId, qty], idx) => {
                            const pp = prePrepItems.find((p) => p.id === ppId)
                            return (
                              <span key={idx} className="text-[10px] font-mono px-2 py-0.5 rounded-lg bg-purple-950/40 border border-purple-900/30 text-purple-300">
                                🔪 {pp?.name ?? 'Prep'}: {qty} {pp?.unit ?? ''}
                              </span>
                            )
                          })}
                        </div>
                      </div>
                    )
                  })()}
                </div>
              ) : (
                <div className="bg-slate-950/40 border border-dashed border-slate-850 p-3.5 rounded-2xl text-center">
                  <p className="text-xs text-slate-500 italic">No dishes assigned to {slot.name}.</p>
                </div>
              )}
            </div>
          )
        })}
      </div>

      {/* DUAL AGGREGATORS: Grocery Requirements & Pre-Prep Batch Requirements */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* 🛒 Aggregated Groceries List */}
        <div className="bg-slate-900/40 border border-slate-800/80 p-4 rounded-3xl space-y-3 shadow-lg">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2">
            <h4 className="text-sm font-bold text-slate-200 flex items-center gap-1.5">
              <span>🛒</span> Weekly Grocery Requirements
            </h4>
            <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-400">
              {Object.keys(ingredientTotals).length} items
            </span>
          </div>

          {Object.keys(ingredientTotals).length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-60 overflow-y-auto pr-1">
              {Object.entries(ingredientTotals).map(([ingId, qty]) => {
                const ing = ingredients.find((i) => i.id === ingId)
                const stock = ing?.stockQuantity ?? 0
                return (
                  <div key={ingId} className="bg-slate-950/80 p-2.5 rounded-xl border border-slate-850 flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-300 truncate">{ing?.name ?? 'Unknown'}</span>
                    <span className="text-xs font-mono font-bold text-cyan-400 ml-2 shrink-0">
                      {qty.normal}{qty.min !== qty.normal ? ` (${qty.min}m)` : ''} {ing?.unit ?? ''} · stock {stock}
                    </span>
                  </div>
                )
              })}
            </div>
          ) : (
            <p className="text-xs text-slate-500 italic py-3 text-center">No grocery items required for this week's plan.</p>
          )}
        </div>

        {/* 🔪 Aggregated Pre-Prep Batch List */}
        <div className="bg-slate-900/40 border border-slate-800/80 p-4 rounded-3xl space-y-3 shadow-lg">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2">
            <h4 className="text-sm font-bold text-slate-200 flex items-center gap-1.5">
              <span>🔪</span> Batch Pre-Prep Requirements
            </h4>
            <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-lg bg-slate-950 border border-slate-800 text-purple-400">
              {Object.keys(prePrepTotals).length} items
            </span>
          </div>

          {Object.keys(prePrepTotals).length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-60 overflow-y-auto pr-1">
              {Object.entries(prePrepTotals).map(([ppId, qty]) => {
                const pp = prePrepItems.find((p) => p.id === ppId)
                return (
                  <div key={ppId} className="bg-purple-950/30 p-2.5 rounded-xl border border-purple-900/30 flex items-center justify-between">
                    <span className="text-xs font-semibold text-purple-200 truncate">{pp?.name ?? 'Unknown'}</span>
                    <span className="text-xs font-mono font-bold text-purple-400 ml-2 shrink-0">
                      {qty} {pp?.unit ?? ''}
                    </span>
                  </div>
                )
              })}
            </div>
          ) : (
            <p className="text-xs text-slate-500 italic py-3 text-center">No batch pre-prep items required for this week's plan.</p>
          )}
        </div>
      </div>
    </div>
  )
}

/* =========================================================================
   2. RECIPES CATALOG VIEW
   ========================================================================= */
function RecipesView() {
  const { recipes, ingredients, prePrepItems, eatingSlots, addRecipe, updateRecipe, deleteRecipe } = useMenuStore()
  const [editingRecipe, setEditingRecipe] = useState<Recipe | null>(null)
  const [isCreating, setIsCreating] = useState(false)
  const [search, setSearch] = useState('')

  const activeSlots = getSortedEatingSlots(eatingSlots)
  const q = search.trim().toLowerCase()
  const filteredRecipes = q
    ? recipes.filter((recipe) => {
        const slotName = activeSlots.find((s) => s.id === recipe.mealGroup)?.name ?? ''
        const ingNames = recipe.ingredients
          .map((ref) => ingredients.find((i) => i.id === ref.ingredientId)?.name ?? '')
          .join(' ')
        const ppNames = recipe.prePrepItems
          .map((ref) => prePrepItems.find((p) => p.id === ref.prePrepId)?.name ?? '')
          .join(' ')
        return `${recipe.title} ${recipe.mealGroup} ${slotName} ${recipe.notes ?? ''} ${ingNames} ${ppNames}`
          .toLowerCase()
          .includes(q)
      })
    : recipes

  return (
    <div className="space-y-4 animate-in fade-in duration-200">
      {/* Catalog Header & Action */}
      <div className="flex items-center justify-between bg-slate-900/60 p-4 border border-slate-800/80 rounded-3xl">
        <div>
          <h3 className="text-sm font-bold text-slate-200 flex items-center gap-1.5">
            <span>🍲</span> Recipe Catalog
          </h3>
          <p className="text-xs text-slate-400">Store recipes, raw ingredient quantities, calories & pre-prep items.</p>
        </div>
        <button
          onClick={() => {
            setEditingRecipe(null)
            setIsCreating(true)
          }}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-cyan-500 hover:bg-cyan-400 text-slate-950 transition-all cursor-pointer shadow-md shadow-cyan-950/40 active:scale-95"
        >
          <PlusIcon /> Add Recipe
        </button>
      </div>

      <SearchBar
        value={search}
        onChange={setSearch}
        placeholder="Search recipes, ingredients, pre-prep, or meal slot…"
        countLabel={`${filteredRecipes.length}/${recipes.length}`}
      />

      {/* Recipe Cards List */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {filteredRecipes.map((recipe) => {
          const slot = activeSlots.find((s) => s.id === recipe.mealGroup)
          return (
            <div key={recipe.id} className="bg-slate-900/40 border border-slate-800/80 p-4 rounded-3xl space-y-3 shadow-md flex flex-col justify-between">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-sm font-bold text-slate-100 truncate">{recipe.title}</h4>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-[10px] uppercase font-extrabold text-cyan-400 bg-cyan-950/50 border border-cyan-900/40 px-2 py-0.5 rounded-lg">
                      {slot?.name || recipe.mealGroup}
                    </span>
                    {recipe.calories && (
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded-lg bg-amber-950/50 border border-amber-900/30 text-amber-300 font-bold flex items-center gap-1">
                        <FireIcon /> {recipe.calories} kcal
                      </span>
                    )}
                  </div>
                </div>

                {recipe.prepTimeMinutes && (
                  <p className="text-[10px] font-mono text-slate-400">⏱️ Prep Time: {recipe.prepTimeMinutes} mins</p>
                )}

                {/* Raw Ingredients */}
                {recipe.ingredients.length > 0 && (
                  <div className="space-y-1">
                    <span className="text-[10px] font-bold uppercase text-slate-400 block">Groceries:</span>
                    <div className="flex flex-wrap gap-1">
                      {recipe.ingredients.map((ingRef, idx) => {
                        const ing = ingredients.find((i) => i.id === ingRef.ingredientId)
                        return (
                          <span key={idx} className="text-[10px] font-mono px-2 py-0.5 rounded-lg bg-slate-950 border border-slate-850 text-slate-300">
                            {ing?.name ?? 'Item'}: {ingRef.quantity}
                            {ingRef.minQuantity !== undefined && ingRef.minQuantity !== ingRef.quantity
                              ? ` (min ${ingRef.minQuantity})`
                              : ''}{' '}
                            {ing?.unit ?? ''}
                            {ingRef.scaling && ingRef.scaling.mode !== 'linear'
                              ? ` [${ingRef.scaling.mode === 'power' ? `n^${ingRef.scaling.exponent ?? 0.65}` : ingRef.scaling.mode}]`
                              : ''}
                          </span>
                        )
                      })}
                    </div>
                  </div>
                )}

                {/* Pre-Prep Items */}
                {recipe.prePrepItems && recipe.prePrepItems.length > 0 && (
                  <div className="space-y-1 pt-1">
                    <span className="text-[10px] font-bold uppercase text-purple-400 block">Batch Pre-Prep:</span>
                    <div className="flex flex-wrap gap-1">
                      {recipe.prePrepItems.map((ppRef, idx) => {
                        const pp = prePrepItems.find((p) => p.id === ppRef.prePrepId)
                        return (
                          <span key={idx} className="text-[10px] font-mono px-2 py-0.5 rounded-lg bg-purple-950/40 border border-purple-900/30 text-purple-300">
                            🔪 {pp?.name ?? 'Prep'}: {ppRef.quantity} {pp?.unit ?? ''}
                          </span>
                        )
                      })}
                    </div>
                  </div>
                )}

                {recipe.notes && <p className="text-xs text-slate-400 italic pt-1">{recipe.notes}</p>}
              </div>

              {/* Edit/Delete Actions */}
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-850">
                <button
                  onClick={() => {
                    setEditingRecipe(recipe)
                    setIsCreating(false)
                  }}
                  className="text-xs px-3 py-1 rounded-xl bg-slate-950 hover:bg-slate-900 text-slate-300 border border-slate-800 cursor-pointer"
                >
                  Edit
                </button>
                <button
                  onClick={() => deleteRecipe(recipe.id)}
                  className="text-xs px-3 py-1 rounded-xl bg-rose-950/40 hover:bg-rose-950 text-rose-300 border border-rose-900/40 cursor-pointer"
                >
                  Delete
                </button>
              </div>
            </div>
          )
        })}
        {recipes.length === 0 && (
          <div className="col-span-full bg-slate-900/20 border border-dashed border-slate-800 p-8 rounded-3xl text-center">
            <p className="text-sm text-slate-400">No recipes added yet.</p>
          </div>
        )}
      </div>

      {/* Editor Modal */}
      {(isCreating || editingRecipe) && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 md:p-6 max-w-xl w-full space-y-4 max-h-[90vh] overflow-y-auto shadow-2xl">
            <h3 className="text-base font-bold text-slate-100">
              {editingRecipe ? 'Edit Recipe' : 'Add New Recipe'}
            </h3>

            <RecipeEditor
              initial={editingRecipe ?? undefined}
              onSave={(recipe) => {
                if (editingRecipe) {
                  updateRecipe(editingRecipe.id, recipe)
                } else {
                  addRecipe(recipe)
                }
                setEditingRecipe(null)
                setIsCreating(false)
              }}
              onCancel={() => {
                setEditingRecipe(null)
                setIsCreating(false)
              }}
            />
          </div>
        </div>
      )}
    </div>
  )
}

/* =========================================================================
   RECIPE EDITOR FORM
   ========================================================================= */
function RecipeEditor({
  initial,
  onSave,
  onCancel,
}: {
  initial?: Recipe
  onSave: (recipe: Recipe) => void
  onCancel: () => void
}) {
  const { ingredients, prePrepItems, eatingSlots } = useMenuStore()
  const activeSlots = getSortedEatingSlots(eatingSlots)

  const [title, setTitle] = useState(initial?.title ?? '')
  const [mealGroup, setMealGroup] = useState<string>(initial?.mealGroup ?? activeSlots[0]?.id ?? 'lunch')
  const [prepTime, setPrepTime] = useState<number | undefined>(initial?.prepTimeMinutes)
  const [calories, setCalories] = useState<number | undefined>(initial?.calories)
  const [notes, setNotes] = useState(initial?.notes ?? '')

  const [recipeIngredients, setRecipeIngredients] = useState<RecipeIngredient[]>(
    initial?.ingredients ?? []
  )
  const [recipePrePreps, setRecipePrePreps] = useState<{ prePrepId: string; quantity: number }[]>(
    initial?.prePrepItems ?? []
  )

  const handleSave = () => {
    if (!title.trim()) return
    onSave({
      id: initial?.id ?? crypto.randomUUID(),
      title: title.trim(),
      mealGroup,
      prepTimeMinutes: prepTime,
      calories: calories,
      notes: notes.trim() || undefined,
      ingredients: recipeIngredients.filter((i) => i.ingredientId && i.quantity > 0),
      prePrepItems: recipePrePreps.filter((p) => p.prePrepId && p.quantity > 0),
    })
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
        <div className="sm:col-span-2">
          <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
            Recipe Title
          </label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Avocado Toast, Grilled Chicken"
            className="text-sm px-3.5 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:ring-1 focus:ring-cyan-500 focus:outline-none"
          />
        </div>
        <div>
          <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
            Eating Slot
          </label>
          <select
            value={mealGroup}
            onChange={(e) => setMealGroup(e.target.value)}
            className="text-xs px-3 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none cursor-pointer"
          >
            {activeSlots.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
            Calories (kcal)
          </label>
          <input
            type="number"
            value={calories ?? ''}
            onChange={(e) => setCalories(e.target.value ? Number(e.target.value) : undefined)}
            placeholder="e.g. 450"
            className="text-xs px-3 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-amber-400 font-mono font-bold focus:outline-none"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
            Prep Time (mins)
          </label>
          <input
            type="number"
            value={prepTime ?? ''}
            onChange={(e) => setPrepTime(e.target.value ? Number(e.target.value) : undefined)}
            placeholder="mins"
            className="text-xs px-3 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none"
          />
        </div>
        <div>
          <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
            Instructions / Notes
          </label>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Recipe steps or serving notes"
            className="text-xs px-3 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none"
          />
        </div>
      </div>

      {/* Raw Ingredients Section */}
      <div className="space-y-2 border-t border-slate-800 pt-3">
        <div className="flex items-center justify-between">
          <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Raw Ingredients Required (1-Person Baseline: Normal, Optional Min, Scaling)
          </label>
          <button
            type="button"
            onClick={() => setRecipeIngredients([...recipeIngredients, { ingredientId: '', quantity: 100 }])}
            className="text-[10px] font-bold px-2 py-1 bg-slate-950 hover:bg-slate-900 border border-slate-800 text-cyan-400 rounded-lg cursor-pointer"
          >
            + Add Ingredient
          </button>
        </div>

        {recipeIngredients.map((row, idx) => (
          <div key={idx} className="flex flex-wrap items-center gap-1.5 bg-slate-950/40 p-2 rounded-xl border border-slate-850">
            <select
              value={row.ingredientId}
              onChange={(e) => {
                const updated = [...recipeIngredients]
                updated[idx] = { ...updated[idx], ingredientId: e.target.value }
                setRecipeIngredients(updated)
              }}
              className="text-xs px-2.5 py-1.5 flex-1 min-w-[140px] bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none cursor-pointer"
            >
              <option value="">-- Select Ingredient --</option>
              {ingredients.map((ing) => (
                <option key={ing.id} value={ing.id}>
                  {ing.name} ({ing.unit})
                </option>
              ))}
            </select>
            <input
              type="number"
              step="any"
              value={row.quantity}
              onChange={(e) => {
                const updated = [...recipeIngredients]
                updated[idx] = { ...updated[idx], quantity: Number(e.target.value) }
                setRecipeIngredients(updated)
              }}
              placeholder="Normal"
              title="Normal 1-person quantity"
              className="text-xs px-2 py-1.5 w-20 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 text-center font-mono focus:outline-none"
            />
            <input
              type="number"
              step="any"
              min={0}
              value={row.minQuantity ?? ''}
              onChange={(e) => {
                const updated = [...recipeIngredients]
                updated[idx] = {
                  ...updated[idx],
                  minQuantity: e.target.value === '' ? undefined : Number(e.target.value),
                }
                setRecipeIngredients(updated)
              }}
              placeholder="Min"
              title="Minimum 1-person quantity (blank = same as Normal)"
              className="text-xs px-2 py-1.5 w-16 bg-slate-950 border border-slate-800 rounded-xl text-amber-300 text-center font-mono focus:outline-none"
            />
            <select
              value={row.scaling?.mode ?? 'auto'}
              onChange={(e) => {
                const mode = e.target.value
                const updated = [...recipeIngredients]
                if (mode === 'auto') {
                  const { scaling: _drop, ...rest } = updated[idx]
                  updated[idx] = rest
                } else {
                  updated[idx] = {
                    ...updated[idx],
                    scaling: {
                      mode: mode as IngredientScaleMode,
                      ...(mode === 'power' ? { exponent: updated[idx].scaling?.exponent ?? 0.65 } : {}),
                    },
                  }
                }
                setRecipeIngredients(updated)
              }}
              className="text-[11px] px-2 py-1.5 bg-slate-950 border border-slate-800 rounded-xl text-indigo-300 cursor-pointer"
              title="Multi-person scaling mode"
            >
              <option value="auto">Scale: Auto</option>
              <option value="linear">Linear (n×)</option>
              <option value="power">Sublinear (n^0.65)</option>
              <option value="fixed">Fixed (1×)</option>
            </select>
            {row.scaling?.mode === 'power' && (
              <input
                type="number"
                step="0.05"
                min={0}
                max={1.5}
                value={row.scaling.exponent ?? 0.65}
                onChange={(e) => {
                  const updated = [...recipeIngredients]
                  updated[idx] = {
                    ...updated[idx],
                    scaling: { mode: 'power', exponent: Number(e.target.value) },
                  }
                  setRecipeIngredients(updated)
                }}
                title="Exponent (e.g. 0.65)"
                className="text-xs px-1.5 py-1.5 w-14 bg-slate-950 border border-slate-800 rounded-xl text-indigo-300 text-center font-mono"
              />
            )}
            <button
              type="button"
              onClick={() => setRecipeIngredients(recipeIngredients.filter((_, i) => i !== idx))}
              className="p-1.5 text-slate-500 hover:text-rose-400 cursor-pointer"
            >
              <TrashIcon />
            </button>
          </div>
        ))}
      </div>

      {/* Pre-Prep Items Section */}
      <div className="space-y-2 border-t border-slate-800 pt-3">
        <div className="flex items-center justify-between">
          <label className="text-[10px] font-bold uppercase tracking-wider text-purple-400">
            Batch Pre-Prep Requirements
          </label>
          <button
            type="button"
            onClick={() => setRecipePrePreps([...recipePrePreps, { prePrepId: '', quantity: 1 }])}
            className="text-[10px] font-bold px-2 py-1 bg-slate-950 hover:bg-slate-900 border border-slate-800 text-purple-400 rounded-lg cursor-pointer"
          >
            + Add Pre-Prep Item
          </button>
        </div>

        {recipePrePreps.map((row, idx) => (
          <div key={idx} className="flex items-center gap-2">
            <select
              value={row.prePrepId}
              onChange={(e) => {
                const updated = [...recipePrePreps]
                updated[idx].prePrepId = e.target.value
                setRecipePrePreps(updated)
              }}
              className="text-xs px-3 py-1.5 flex-1 bg-slate-950 border border-slate-800 rounded-xl text-purple-200 focus:outline-none cursor-pointer"
            >
              <option value="">-- Select Pre-Prep Item --</option>
              {prePrepItems.map((pp) => (
                <option key={pp.id} value={pp.id}>
                  {pp.name} ({pp.unit})
                </option>
              ))}
            </select>
            <input
              type="number"
              step="any"
              value={row.quantity}
              onChange={(e) => {
                const updated = [...recipePrePreps]
                updated[idx].quantity = Number(e.target.value)
                setRecipePrePreps(updated)
              }}
              placeholder="Qty"
              className="text-xs px-2.5 py-1.5 w-20 bg-slate-950 border border-slate-800 rounded-xl text-purple-300 text-center font-mono focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setRecipePrePreps(recipePrePreps.filter((_, i) => i !== idx))}
              className="p-1.5 text-slate-500 hover:text-rose-400 cursor-pointer"
            >
              <TrashIcon />
            </button>
          </div>
        ))}
      </div>

      <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 text-xs font-semibold bg-slate-950 hover:bg-slate-900 text-slate-400 border border-slate-800 rounded-xl cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={handleSave}
          className="px-5 py-2 text-xs font-bold bg-cyan-500 hover:bg-cyan-400 text-slate-950 rounded-xl transition-all cursor-pointer shadow-md active:scale-95"
        >
          Save Recipe
        </button>
      </div>
    </div>
  )
}

/* =========================================================================
   3. INGREDIENTS DIRECTORY VIEW
   ========================================================================= */
function IngredientsView() {
  const { ingredients, addIngredient, updateIngredient, deleteIngredient } = useMenuStore()
  const [editingIngredient, setEditingIngredient] = useState<Ingredient | null>(null)
  const [isCreating, setIsCreating] = useState(false)
  const [search, setSearch] = useState('')

  const q = search.trim().toLowerCase()
  const filteredIngredients = q
    ? ingredients.filter((ing) =>
        `${ing.name} ${ing.category} ${ing.unit} ${ing.notes ?? ''}`.toLowerCase().includes(q)
      )
    : ingredients

  return (
    <div className="space-y-4 animate-in fade-in duration-200">
      <div className="flex items-center justify-between bg-slate-900/60 p-4 border border-slate-800/80 rounded-3xl">
        <div>
          <h3 className="text-sm font-bold text-slate-200 flex items-center gap-1.5">
            <span>🥬</span> Ingredients Directory
          </h3>
          <p className="text-xs text-slate-400">Store raw ingredients, picture reference URLs, measurement units & stock notes.</p>
        </div>
        <button
          onClick={() => {
            setEditingIngredient(null)
            setIsCreating(true)
          }}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-cyan-500 hover:bg-cyan-400 text-slate-950 transition-all cursor-pointer shadow-md active:scale-95"
        >
          <PlusIcon /> Add Ingredient
        </button>
      </div>

      <SearchBar
        value={search}
        onChange={setSearch}
        placeholder="Search ingredients by name, category, unit, or note…"
        countLabel={`${filteredIngredients.length}/${ingredients.length}`}
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
        {filteredIngredients.map((ing) => (
          <div key={ing.id} className="bg-slate-900/40 border border-slate-800/80 p-4 rounded-3xl space-y-3 shadow-md flex flex-col justify-between">
            <div className="space-y-2">
              {ing.imageUrl && (
                <div className="w-full h-32 rounded-2xl overflow-hidden bg-slate-950 border border-slate-850">
                  <img src={ing.imageUrl} alt={ing.name} className="w-full h-full object-cover" />
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-sm font-bold text-slate-100 truncate">{ing.name}</h4>
                <div className="flex items-center gap-1 shrink-0">
                  <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-lg bg-slate-950 border border-slate-800 text-emerald-300">
                    {ing.stockQuantity ?? 0} {ing.unit}
                  </span>
                </div>
              </div>
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">{ing.category}</p>
              {ing.notes && <p className="text-xs text-slate-400 italic">{ing.notes}</p>}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-850">
              <button
                onClick={() => {
                  setEditingIngredient(ing)
                  setIsCreating(false)
                }}
                className="text-xs px-3 py-1 rounded-xl bg-slate-950 hover:bg-slate-900 text-slate-300 border border-slate-800 cursor-pointer"
              >
                Edit
              </button>
              <button
                onClick={() => deleteIngredient(ing.id)}
                className="text-xs px-3 py-1 rounded-xl bg-rose-950/40 hover:bg-rose-950 text-rose-300 border border-rose-900/40 cursor-pointer"
              >
                Delete
              </button>
            </div>
          </div>
        ))}
        {ingredients.length === 0 && (
          <div className="col-span-full bg-slate-900/20 border border-dashed border-slate-800 p-8 rounded-3xl text-center">
            <p className="text-sm text-slate-400">No ingredients added yet.</p>
          </div>
        )}
      </div>

      {(isCreating || editingIngredient) && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 md:p-6 max-w-md w-full space-y-4 shadow-2xl">
            <h3 className="text-base font-bold text-slate-100">
              {editingIngredient ? 'Edit Ingredient' : 'Add New Ingredient'}
            </h3>

            <IngredientEditor
              initial={editingIngredient ?? undefined}
              onSave={(ing) => {
                if (editingIngredient) {
                  updateIngredient(editingIngredient.id, ing)
                } else {
                  addIngredient(ing)
                }
                setEditingIngredient(null)
                setIsCreating(false)
              }}
              onCancel={() => {
                setEditingIngredient(null)
                setIsCreating(false)
              }}
            />
          </div>
        </div>
      )}
    </div>
  )
}

function IngredientEditor({
  initial,
  onSave,
  onCancel,
}: {
  initial?: Ingredient
  onSave: (ing: Ingredient) => void
  onCancel: () => void
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [category, setCategory] = useState(initial?.category ?? 'Produce')
  const [unit, setUnit] = useState(initial?.unit ?? 'g')
  const [stockQuantity, setStockQuantity] = useState<string>(String(initial?.stockQuantity ?? 0))
  const [shelfLifeDays, setShelfLifeDays] = useState<string>(
    initial?.shelfLifeDays !== undefined ? String(initial.shelfLifeDays) : ''
  )
  const [expiresAt, setExpiresAt] = useState(initial?.expiresAt ?? '')
  const [scaleMode, setScaleMode] = useState<'auto' | IngredientScaleMode>(
    initial?.defaultScaling?.mode ?? 'auto'
  )
  const [imageUrl, setImageUrl] = useState(initial?.imageUrl ?? '')
  const [notes, setNotes] = useState(initial?.notes ?? '')

  const handleSave = () => {
    if (!name.trim()) return
    const parsedStock = Number(stockQuantity)
    const parsedShelf = shelfLifeDays.trim() ? Number(shelfLifeDays) : undefined
    const defaultScaling: IngredientScalingRule | undefined =
      scaleMode === 'auto'
        ? undefined
        : { mode: scaleMode, ...(scaleMode === 'power' ? { exponent: 0.65 } : {}) }
    onSave({
      id: initial?.id ?? crypto.randomUUID(),
      name: name.trim(),
      category: category.trim(),
      unit: unit.trim() || 'g',
      stockQuantity: Number.isFinite(parsedStock) && parsedStock >= 0 ? parsedStock : 0,
      lastWeighedAt: new Date().toISOString(),
      shelfLifeDays: parsedShelf !== undefined && Number.isFinite(parsedShelf) ? parsedShelf : undefined,
      expiresAt: expiresAt.trim() || undefined,
      defaultScaling,
      imageUrl: imageUrl.trim() || undefined,
      notes: notes.trim() || undefined,
    })
  }

  return (
    <div className="space-y-3">
      <div>
        <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Ingredient Name</label>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Avocado, Olive Oil, Chicken Breast"
          className="text-xs px-3 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none"
        />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Category</label>
          <input
            type="text"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            placeholder="Produce, Dairy, Spices, Oils"
            className="text-xs px-3 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none"
          />
        </div>
        <div>
          <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Unit (g / ml / pcs)</label>
          <input
            type="text"
            value={unit}
            onChange={(e) => setUnit(e.target.value)}
            placeholder="g, ml, pcs"
            className="text-xs px-3 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none"
          />
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <div>
          <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Weighed Stock</label>
          <input
            type="number"
            step="any"
            min={0}
            value={stockQuantity}
            onChange={(e) => setStockQuantity(e.target.value)}
            className="text-xs px-2.5 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-emerald-300 font-mono focus:outline-none"
          />
        </div>
        <div>
          <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Shelf Life (days)</label>
          <input
            type="number"
            min={0}
            value={shelfLifeDays}
            onChange={(e) => setShelfLifeDays(e.target.value)}
            placeholder="e.g. 5"
            className="text-xs px-2.5 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-slate-200 font-mono focus:outline-none"
          />
        </div>
        <div>
          <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Default Scale</label>
          <select
            value={scaleMode}
            onChange={(e) => setScaleMode(e.target.value as 'auto' | IngredientScaleMode)}
            className="text-[11px] px-2 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-indigo-300 cursor-pointer"
          >
            <option value="auto">Auto (cat)</option>
            <option value="linear">Linear</option>
            <option value="power">Power 0.65</option>
            <option value="fixed">Fixed 1×</option>
          </select>
        </div>
      </div>

      <div>
        <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Explicit Expiry Date (Optional)</label>
        <input
          type="date"
          value={expiresAt}
          onChange={(e) => setExpiresAt(e.target.value)}
          className="text-xs px-3 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-slate-200 font-mono focus:outline-none"
        />
      </div>

      <div>
        <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Picture Reference URL</label>
        <input
          type="url"
          value={imageUrl}
          onChange={(e) => setImageUrl(e.target.value)}
          placeholder="https://..."
          className="text-xs px-3 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none"
        />
      </div>

      <div>
        <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Inventory Notes</label>
        <input
          type="text"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Storage or brand preferences"
          className="text-xs px-3 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none"
        />
      </div>

      <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-1.5 text-xs font-semibold bg-slate-950 text-slate-400 border border-slate-800 rounded-xl cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={handleSave}
          className="px-4 py-1.5 text-xs font-bold bg-cyan-500 text-slate-950 rounded-xl shadow-md active:scale-95 cursor-pointer"
        >
          Save
        </button>
      </div>
    </div>
  )
}

/* =========================================================================
   4. PRE-PREP ITEMS DIRECTORY VIEW
   ========================================================================= */
function PrePrepView() {
  const { prePrepItems, addPrePrepItem, updatePrePrepItem, deletePrePrepItem } = useMenuStore()
  const [editingItem, setEditingItem] = useState<PrePrepItem | null>(null)
  const [isCreating, setIsCreating] = useState(false)
  const [search, setSearch] = useState('')

  const q = search.trim().toLowerCase()
  const filteredPrePrep = q
    ? prePrepItems.filter((item) =>
        `${item.name} ${item.unit} ${item.notes ?? ''}`.toLowerCase().includes(q)
      )
    : prePrepItems

  return (
    <div className="space-y-4 animate-in fade-in duration-200">
      <div className="flex items-center justify-between bg-slate-900/60 p-4 border border-slate-800/80 rounded-3xl">
        <div>
          <h3 className="text-sm font-bold text-purple-300 flex items-center gap-1.5">
            <span>🔪</span> Pre-Prep Items Directory
          </h3>
          <p className="text-xs text-slate-400">Manage batch pre-prep items (e.g. Chopped Onions, Pastes, Boiled Items) for multiple recipes.</p>
        </div>
        <button
          onClick={() => {
            setEditingItem(null)
            setIsCreating(true)
          }}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-purple-500 hover:bg-purple-400 text-white transition-all cursor-pointer shadow-md active:scale-95"
        >
          <PlusIcon /> Add Pre-Prep Item
        </button>
      </div>

      <SearchBar
        value={search}
        onChange={setSearch}
        placeholder="Search pre-prep items…"
        countLabel={`${filteredPrePrep.length}/${prePrepItems.length}`}
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
        {filteredPrePrep.map((item) => (
          <div key={item.id} className="bg-purple-950/20 border border-purple-900/30 p-4 rounded-3xl space-y-3 shadow-md flex flex-col justify-between">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-sm font-bold text-purple-200 truncate">🔪 {item.name}</h4>
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-lg bg-slate-950 border border-purple-900/40 text-purple-300 shrink-0">
                  {item.unit}
                </span>
              </div>
              {item.notes && <p className="text-xs text-slate-400 italic pt-1">{item.notes}</p>}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-purple-900/30">
              <button
                onClick={() => {
                  setEditingItem(item)
                  setIsCreating(false)
                }}
                className="text-xs px-3 py-1 rounded-xl bg-slate-950 hover:bg-slate-900 text-slate-300 border border-slate-800 cursor-pointer"
              >
                Edit
              </button>
              <button
                onClick={() => deletePrePrepItem(item.id)}
                className="text-xs px-3 py-1 rounded-xl bg-rose-950/40 hover:bg-rose-950 text-rose-300 border border-rose-900/40 cursor-pointer"
              >
                Delete
              </button>
            </div>
          </div>
        ))}
        {prePrepItems.length === 0 && (
          <div className="col-span-full bg-slate-900/20 border border-dashed border-slate-800 p-8 rounded-3xl text-center">
            <p className="text-sm text-slate-400">No pre-prep items added yet.</p>
          </div>
        )}
      </div>

      {(isCreating || editingItem) && (
        <div className="fixed inset-0 bg-slate-955/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 md:p-6 max-w-md w-full space-y-4 shadow-2xl">
            <h3 className="text-base font-bold text-slate-100">
              {editingItem ? 'Edit Pre-Prep Item' : 'Add Pre-Prep Item'}
            </h3>

            <PrePrepEditor
              initial={editingItem ?? undefined}
              onSave={(item) => {
                if (editingItem) {
                  updatePrePrepItem(editingItem.id, item)
                } else {
                  addPrePrepItem(item)
                }
                setEditingItem(null)
                setIsCreating(false)
              }}
              onCancel={() => {
                setEditingItem(null)
                setIsCreating(false)
              }}
            />
          </div>
        </div>
      )}
    </div>
  )
}

function PrePrepEditor({
  initial,
  onSave,
  onCancel,
}: {
  initial?: PrePrepItem
  onSave: (item: PrePrepItem) => void
  onCancel: () => void
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [unit, setUnit] = useState(initial?.unit ?? 'grams')
  const [notes, setNotes] = useState(initial?.notes ?? '')

  const handleSave = () => {
    if (!name.trim()) return
    onSave({
      id: initial?.id ?? crypto.randomUUID(),
      name: name.trim(),
      unit: unit.trim(),
      notes: notes.trim() || undefined,
    })
  }

  return (
    <div className="space-y-3">
      <div>
        <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Pre-Prep Item Name</label>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Chopped Onions, Ginger Garlic Paste"
          className="text-xs px-3 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-purple-200 focus:outline-none"
        />
      </div>

      <div>
        <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Unit</label>
        <input
          type="text"
          value={unit}
          onChange={(e) => setUnit(e.target.value)}
          placeholder="grams, tbsp, cups, batches"
          className="text-xs px-3 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none"
        />
      </div>

      <div>
        <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Storage & Shelf-Life Notes</label>
        <input
          type="text"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="e.g. Refrigerate for up to 3 days"
          className="text-xs px-3 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none"
        />
      </div>

      <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-1.5 text-xs font-semibold bg-slate-950 text-slate-400 border border-slate-800 rounded-xl cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={handleSave}
          className="px-4 py-1.5 text-xs font-bold bg-purple-500 text-white rounded-xl shadow-md active:scale-95 cursor-pointer"
        >
          Save
        </button>
      </div>
    </div>
  )
}

/* =========================================================================
   5. VARIABLE EATING SLOTS CONFIGURATION VIEW
   ========================================================================= */
function EatingSlotsView() {
  const { eatingSlots, addEatingSlot, updateEatingSlot, deleteEatingSlot } = useMenuStore()
  const [editingSlot, setEditingSlot] = useState<EatingSlot | null>(null)
  const [isCreating, setIsCreating] = useState(false)
  const [search, setSearch] = useState('')

  const activeSlots = getSortedEatingSlots(eatingSlots)
  const q = search.trim().toLowerCase()
  const filteredSlots = q
    ? activeSlots.filter((slot) =>
        `${slot.name} ${slot.id} ${slot.scheduledTime ?? ''}`.toLowerCase().includes(q)
      )
    : activeSlots

  return (
    <div className="space-y-4 animate-in fade-in duration-200">
      <div className="flex items-center justify-between bg-slate-900/60 p-4 border border-slate-800/80 rounded-3xl">
        <div>
          <h3 className="text-sm font-bold text-slate-200 flex items-center gap-1.5">
            <span>⚙️</span> Eating Slots & Schedule
          </h3>
          <p className="text-xs text-slate-400">Add, adjust, or rename eating slots and target scheduled meal times.</p>
        </div>
        <button
          onClick={() => {
            setEditingSlot(null)
            setIsCreating(true)
          }}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-cyan-500 hover:bg-cyan-400 text-slate-950 transition-all cursor-pointer shadow-md active:scale-95"
        >
          <PlusIcon /> Add Eating Slot
        </button>
      </div>

      <SearchBar
        value={search}
        onChange={setSearch}
        placeholder="Search eating slots…"
        countLabel={`${filteredSlots.length}/${activeSlots.length}`}
      />

      {/* Eating Slots Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
        {filteredSlots.map((slot) => (
          <div key={slot.id} className="bg-slate-900/40 border border-slate-800/80 p-4 rounded-3xl space-y-3 shadow-md flex flex-col justify-between">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-bold text-slate-100 flex items-center gap-2">
                  <span>{slot.icon || '🍱'}</span>
                  <span>{slot.name}</span>
                </h4>
                {slot.scheduledTime && (
                  <span className="text-xs font-mono font-bold px-2 py-0.5 rounded-lg bg-slate-950 border border-slate-800 text-cyan-400 flex items-center gap-1">
                    <ClockIcon /> {slot.scheduledTime}
                  </span>
                )}
              </div>
              <p className="text-[10px] font-mono text-slate-500">ID: {slot.id}</p>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-850">
              <button
                onClick={() => {
                  setEditingSlot(slot)
                  setIsCreating(false)
                }}
                className="text-xs px-3 py-1 rounded-xl bg-slate-950 hover:bg-slate-900 text-slate-300 border border-slate-800 cursor-pointer"
              >
                Edit
              </button>
              <button
                onClick={() => deleteEatingSlot(slot.id)}
                className="text-xs px-3 py-1 rounded-xl bg-rose-955/40 hover:bg-rose-950 text-rose-300 border border-rose-900/40 cursor-pointer"
              >
                Delete
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Editor Modal */}
      {(isCreating || editingSlot) && (
        <div className="fixed inset-0 bg-slate-955/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 md:p-6 max-w-md w-full space-y-4 shadow-2xl">
            <h3 className="text-base font-bold text-slate-100">
              {editingSlot ? 'Edit Eating Slot' : 'Add New Eating Slot'}
            </h3>

            <EatingSlotEditor
              initial={editingSlot ?? undefined}
              onSave={(slot) => {
                if (editingSlot) {
                  updateEatingSlot(editingSlot.id, slot)
                } else {
                  addEatingSlot(slot)
                }
                setEditingSlot(null)
                setIsCreating(false)
              }}
              onCancel={() => {
                setEditingSlot(null)
                setIsCreating(false)
              }}
            />
          </div>
        </div>
      )}
    </div>
  )
}

function EatingSlotEditor({
  initial,
  onSave,
  onCancel,
}: {
  initial?: EatingSlot
  onSave: (slot: EatingSlot) => void
  onCancel: () => void
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [scheduledTime, setScheduledTime] = useState(initial?.scheduledTime ?? '12:00')
  const [icon, setIcon] = useState(initial?.icon ?? '🍱')

  const handleSave = () => {
    if (!name.trim()) return
    const slotId = initial?.id ?? name.toLowerCase().replace(/[^a-z0-9]/g, '_')
    onSave({
      id: slotId,
      name: name.trim(),
      scheduledTime: scheduledTime.trim() || undefined,
      icon: icon.trim() || undefined,
    })
  }

  return (
    <div className="space-y-3">
      <div>
        <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Slot Name</label>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Post-Workout Shake, Early Morning Tea"
          className="text-xs px-3 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none"
        />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Scheduled Time (HH:MM)</label>
          <input
            type="time"
            value={scheduledTime}
            onChange={(e) => setScheduledTime(e.target.value)}
            className="text-xs px-3 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-cyan-400 font-mono font-bold focus:outline-none cursor-pointer"
          />
        </div>
        <div>
          <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Icon / Emoji</label>
          <input
            type="text"
            value={icon}
            onChange={(e) => setIcon(e.target.value)}
            placeholder="⚡, 🌅, ☀️, 🌙"
            className="text-xs px-3 py-2 w-full bg-slate-950 border border-slate-800 rounded-xl text-slate-200 text-center focus:outline-none"
          />
        </div>
      </div>

      <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-1.5 text-xs font-semibold bg-slate-950 text-slate-400 border border-slate-800 rounded-xl cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={handleSave}
          className="px-4 py-1.5 text-xs font-bold bg-cyan-500 text-slate-950 rounded-xl shadow-md active:scale-95 cursor-pointer"
        >
          Save Slot
        </button>
      </div>
    </div>
  )
}

/* =========================================================================
   6. REUSABLE DAY MENU TEMPLATES VIEW
   ========================================================================= */
function DayTemplatesView() {
  const { dayMenuTemplates, recipes, eatingSlots, applyTemplateToDay, deleteDayMenuTemplate } = useMenuStore()
  const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
  const activeSlots = getSortedEatingSlots(eatingSlots)
  const [search, setSearch] = useState('')

  const templates = dayMenuTemplates || []
  const q = search.trim().toLowerCase()
  const filteredTemplates = q
    ? templates.filter((template) => {
        const recipeTitles = activeSlots
          .flatMap((slot) => getSlotRecipeIds(template.slots?.[slot.id]))
          .map((rid) => recipes.find((r) => r.id === rid)?.title ?? '')
          .join(' ')
        return `${template.name} ${recipeTitles}`.toLowerCase().includes(q)
      })
    : templates

  return (
    <div className="space-y-4 animate-in fade-in duration-200">
      <div className="flex items-center justify-between bg-slate-900/60 p-4 border border-slate-800/80 rounded-3xl">
        <div>
          <h3 className="text-sm font-bold text-cyan-300 flex items-center gap-1.5">
            <span>🗂️</span> Day Menu Templates
          </h3>
          <p className="text-xs text-slate-400">Save full-day meal configurations and apply them to any day of the week with 1 click.</p>
        </div>
      </div>

      <SearchBar
        value={search}
        onChange={setSearch}
        placeholder="Search day menu templates or dishes…"
        countLabel={`${filteredTemplates.length}/${templates.length}`}
      />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {filteredTemplates.map((template) => {
          // Compute total template calories
          let templateCalories = 0
          activeSlots.forEach((slot) => {
            const slotData = template.slots?.[slot.id]
            const rIds = getSlotRecipeIds(slotData)
            rIds.forEach((rid) => {
              const r = recipes.find((rec) => rec.id === rid)
              if (r?.calories) templateCalories += r.calories
            })
          })

          return (
            <div key={template.id} className="bg-slate-900/40 border border-slate-800/80 p-4 rounded-3xl space-y-3.5 shadow-lg flex flex-col justify-between">
              <div className="space-y-3">
                <div className="flex items-center justify-between border-b border-slate-850 pb-2">
                  <h4 className="text-base font-extrabold text-slate-100 flex items-center gap-2">
                    <span>🗂️</span>
                    <span>{template.name}</span>
                  </h4>

                  {templateCalories > 0 && (
                    <span className="text-[10px] font-mono px-2.5 py-0.5 rounded-lg bg-amber-955/60 border border-amber-900/40 text-amber-400 font-bold flex items-center gap-1">
                      <FireIcon /> {templateCalories} kcal
                    </span>
                  )}
                </div>

                {/* Eating Slots Breakdown */}
                <div className="space-y-2 text-xs">
                  {activeSlots.map((slot) => {
                    const slotData = template.slots?.[slot.id]
                    const rIds = getSlotRecipeIds(slotData)
                    const slotRecipes = rIds.map((id) => recipes.find((r) => r.id === id)).filter(Boolean) as Recipe[]

                    if (slotRecipes.length === 0) return null

                    return (
                      <div key={slot.id} className="bg-slate-950/80 p-2.5 rounded-2xl border border-slate-850 space-y-1">
                        <span className="text-[10px] font-bold uppercase text-slate-400 flex items-center gap-1">
                          <span>{slot.icon || '🍱'}</span>
                          <span>{slot.name}</span>
                        </span>
                        <div className="flex flex-wrap gap-1">
                          {slotRecipes.map((r) => (
                            <span key={r.id} className="text-[10px] font-semibold px-2 py-0.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-200">
                              {r.title} {r.calories ? `(${r.calories} kcal)` : ''}
                            </span>
                          ))}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>

              {/* Action Bar */}
              <div className="flex items-center justify-between pt-3 border-t border-slate-850 gap-2">
                <select
                  value=""
                  onChange={(e) => {
                    if (e.target.value !== '') {
                      applyTemplateToDay(Number(e.target.value), template.id)
                    }
                  }}
                  className="text-xs px-3 py-1.5 bg-slate-950 border border-cyan-800/40 rounded-xl text-cyan-400 font-bold focus:outline-none cursor-pointer"
                >
                  <option value="">Apply to Day…</option>
                  {DAY_NAMES.map((dayName, idx) => (
                    <option key={idx} value={idx}>
                      Apply to {dayName}
                    </option>
                  ))}
                </select>

                <button
                  onClick={() => deleteDayMenuTemplate(template.id)}
                  className="text-xs px-3 py-1 rounded-xl bg-rose-955/40 hover:bg-rose-950 text-rose-300 border border-rose-900/40 cursor-pointer"
                >
                  Delete Template
                </button>
              </div>
            </div>
          )
        })}

        {(!dayMenuTemplates || dayMenuTemplates.length === 0) && (
          <div className="col-span-full bg-slate-900/20 border border-dashed border-slate-800 p-8 rounded-3xl text-center">
            <p className="text-sm text-slate-400">No day menu templates saved yet.</p>
            <p className="text-xs text-slate-500 mt-1">
              Go to the 📅 Day Planner tab and click "💾 Save Template" to save your custom daily menus!
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
