export type MealGroup = 'breakfast' | 'lunch' | 'dinner' | 'snack' | string

export type IngredientScaleMode = 'linear' | 'power' | 'fixed' | 'table'

export interface IngredientScalingRule {
  mode: IngredientScaleMode
  /** Power exponent when mode === 'power' (default 0.65: sublinear growth for oils/spices). */
  exponent?: number
  /** Explicit peopleCount -> scale multiplier map when mode === 'table'. */
  table?: Record<number, number>
}

// Configurable & Adjustable Eating Slot (e.g. Breakfast, Post-Workout, Lunch, Dinner, Evening Tea)
export interface EatingSlot {
  id: string              // Unique slot key (e.g. 'breakfast', 'post_workout', 'lunch', 'dinner')
  name: string            // Display name (e.g. "Early Morning Tea", "Breakfast", "Post-Workout Shake")
  scheduledTime?: string  // Target HH:MM schedule time (e.g. "08:00", "13:30", "20:00")
  icon?: string           // Visual emoji / icon (e.g. "🌅", "⚡", "☀️", "🍿", "🌙")
}

// Ingredient Object with weighing-machine inventory & scaling defaults
export interface Ingredient {
  id: string
  name: string
  category: string           // e.g. Produce, Dairy, Spices, Pantry, Protein, Bakery, Beverage
  unit: string               // Standard units: g, ml, pcs (or legacy grams/kg/tbsp)
  stockQuantity?: number     // Current leftover weighed quantity in `unit`
  lastWeighedAt?: string     // ISO timestamp of last weigh-in / inventory update
  shelfLifeDays?: number     // Optional shelf life in days from lastWeighedAt / today
  expiresAt?: string         // Optional explicit YYYY-MM-DD expiry date
  defaultScaling?: IngredientScalingRule
  imageUrl?: string          // Image URL or base64 for picture reference
  notes?: string             // Inventory & stock notes
}

// Pre-Prep Item Object (e.g. Chopped Onions, Boiled Potatoes, Ginger-Garlic Paste)
export interface PrePrepItem {
  id: string
  name: string
  unit: string               // e.g. g, pcs, tbsp, cups, batches
  stockQuantity?: number     // Optional leftover pre-prep stock
  lastWeighedAt?: string
  shelfLifeDays?: number
  notes?: string             // Storage instructions, shelf life notes
}

// Recipe Ingredient Reference (1-person baseline)
export interface RecipeIngredient {
  ingredientId: string
  /** Normal 1-person weighed quantity. */
  quantity: number
  /** Minimum 1-person quantity needed to still cook this dish cleanly (defaults to `quantity`). */
  minQuantity?: number
  /** Optional non-linear scaling override for this dish ingredient. */
  scaling?: IngredientScalingRule
}

// Recipe Pre-Prep Reference (1-person baseline)
export interface RecipePrePrep {
  prePrepId: string
  quantity: number
}

// Recipe Object
export interface Recipe {
  id: string
  title: string
  mealGroup: MealGroup       // 'breakfast' | 'lunch' | 'dinner' | 'snack' or custom slot ID
  ingredients: RecipeIngredient[]
  prePrepItems: RecipePrePrep[]
  notes?: string             // Instructions / recipe notes
  prepTimeMinutes?: number
  calories?: number          // Calorie count (kcal per serving)
}

// Per-dish assignment inside an eating slot
export interface DaySlotDish {
  recipeId: string
  peopleCount?: number
  scaleFactorOverride?: number
}

// Meal slot assignment on a specific day (supports multi-recipe + scaling)
export interface DayMealSlot {
  recipeId?: string          // Legacy single recipe ID
  recipeIds?: string[]       // Array of recipe IDs for multi-recipe meals
  customName?: string
  /** Default number of people cooking for this slot (defaults to 1). */
  peopleCount?: number
  /** Optional explicit multiplier overriding automatic scaling for this slot. */
  scaleFactorOverride?: number
  /** Optional per-dish people/scale overrides (mirrors recipeIds order). */
  dishes?: DaySlotDish[]
}

// Helper to extract array of recipe IDs from a slot safely
export function getSlotRecipeIds(slot?: DayMealSlot): string[] {
  if (!slot) return []
  if (slot.dishes && Array.isArray(slot.dishes) && slot.dishes.length > 0) {
    return slot.dishes.map((d) => d.recipeId).filter(Boolean)
  }
  if (slot.recipeIds && Array.isArray(slot.recipeIds)) {
    return slot.recipeIds.filter(Boolean)
  }
  if (slot.recipeId) {
    return [slot.recipeId]
  }
  return []
}

// Helper to extract dish assignments with resolved peopleCount & scale override
export function getSlotDishes(slot?: DayMealSlot): DaySlotDish[] {
  if (!slot) return []
  const defaultPeople = slot.peopleCount && slot.peopleCount > 0 ? slot.peopleCount : 1
  if (slot.dishes && Array.isArray(slot.dishes) && slot.dishes.length > 0) {
    return slot.dishes
      .filter((d) => Boolean(d?.recipeId))
      .map((d) => ({
        recipeId: d.recipeId,
        peopleCount: d.peopleCount && d.peopleCount > 0 ? d.peopleCount : defaultPeople,
        scaleFactorOverride: d.scaleFactorOverride ?? slot.scaleFactorOverride,
      }))
  }
  return getSlotRecipeIds(slot).map((recipeId) => ({
    recipeId,
    peopleCount: defaultPeople,
    scaleFactorOverride: slot.scaleFactorOverride,
  }))
}

// Reusable Day Menu Template
export interface DayMenuTemplate {
  id: string
  name: string                         // e.g. "High Protein Workout Day", "Keto Weekend"
  slots: Record<string, DayMealSlot>   // Key: slotId -> DayMealSlot
}

// Single day menu plan across eating slots
export interface DayMenuPlan {
  dayIndex: number           // 0 = Monday, 1 = Tuesday ... 6 = Sunday
  dayName: string            // "Monday", "Tuesday", etc.
  slots: Record<string, DayMealSlot> // Key: slotId -> DayMealSlot

  // Backward compatibility fields
  breakfast?: DayMealSlot
  lunch?: DayMealSlot
  dinner?: DayMealSlot
  snack?: DayMealSlot
}

// Weekly Menu Plan (Key: 0..6)
export type WeekMenuPlan = Record<number, DayMenuPlan>

export interface ShoppingListManualItem {
  id: string
  name: string
  ingredientId?: string
  quantity: number
  unit: string
  checked: boolean
  notes?: string
}

export interface ShoppingChecklistEntry {
  checked: boolean
  boughtQty?: number
}

export interface ShoppingListState {
  horizonDays: number
  purchasedMap: Record<string, ShoppingChecklistEntry>
  manualItems: ShoppingListManualItem[]
}

export interface MealCookedLog {
  id: string
  date: string        // YYYY-MM-DD
  slotId: string
  peopleCount: number
  recipeIds: string[]
  cookedAt: string    // ISO timestamp
}
