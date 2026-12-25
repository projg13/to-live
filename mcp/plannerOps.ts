import crypto from 'node:crypto'
import { formatTime } from '../src/types/anchor.ts'
import type { Anchor, AnchorTemplate, AnchorTemplateEntry, Slot } from '../src/types/anchor.ts'
import type { CalendarEvent, DayPlan, EventTemplate } from '../src/types/planner.ts'
import {
  getActiveBracket,
  resolveObligationDeadline,
  type DayOfWeekSelection,
  type MonthlyRecurrenceType,
  type Obligation,
  type ObligationRecurrence,
  type ObligationTask,
  type TimeWeight,
  type WeekOfMonthSelection,
  type WeightBracket,
} from '../src/types/obligation.ts'
import type { AutoTriggerCondition, RecoveryPlan, TriggerType } from '../src/types/recovery.ts'
import type { RotEntry } from '../src/types/rot.ts'
import type { DomainSlices } from './operations.ts'
import { getNowInTimezone, parseTimeToMinutes } from './scheduleOps.ts'

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function assertIsoDate(value: string, label: string): string {
  const trimmed = value.trim()
  if (!ISO_DATE_RE.test(trimmed)) {
    throw new Error(`Invalid ${label} "${value}" (expected YYYY-MM-DD)`)
  }
  const [y, m, d] = trimmed.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new Error(`Invalid calendar ${label} "${value}"`)
  }
  return trimmed
}

function findByIdOrName<T extends { id: string }>(
  items: T[],
  id: string | undefined,
  name: string | undefined,
  getName: (item: T) => string
): T | undefined {
  if (id) {
    const exact = items.find((item) => item.id === id)
    if (exact) return exact
  }
  if (name) {
    const q = name.trim().toLowerCase()
    return (
      items.find((item) => getName(item).toLowerCase() === q) ??
      items.find((item) => getName(item).toLowerCase().includes(q))
    )
  }
  return undefined
}

function assertTasksExist(taskIds: string[], slices: DomainSlices): void {
  const valid = new Set(slices.tasks.state.tasks.map((t) => t.id))
  for (const id of taskIds) {
    if (!valid.has(id)) {
      throw new Error(`Task not found: "${id}"`)
    }
  }
}

function assertBlocksExist(blockIds: string[], slices: DomainSlices): void {
  const valid = new Set(slices.blocks.state.blocks.map((b) => b.id))
  for (const id of blockIds) {
    if (!valid.has(id)) {
      throw new Error(`Block not found: "${id}"`)
    }
  }
}

function assertDayPlanExists(dayPlanId: string, slices: DomainSlices): void {
  if (!slices.planner.state.dayPlans.some((p) => p.id === dayPlanId)) {
    throw new Error(`Day plan not found: "${dayPlanId}"`)
  }
}

function normalizeTimeCurve(curve: TimeWeight[], label: string): TimeWeight[] {
  return curve
    .map((pt) => {
      if (!Number.isFinite(pt.time) || pt.time < 0 || pt.time > 1439) {
        throw new Error(`Invalid ${label} time: ${pt.time} (expected 0..1439)`)
      }
      if (!Number.isFinite(pt.value)) {
        throw new Error(`Invalid ${label} value: ${pt.value}`)
      }
      return { time: Math.round(pt.time), value: pt.value }
    })
    .sort((a, b) => a.time - b.time)
}

function normalizeBrackets(brackets: WeightBracket[]): WeightBracket[] {
  return brackets
    .map((b) => {
      if (!Number.isFinite(b.maxDaysRemaining) || b.maxDaysRemaining < 0) {
        throw new Error(`Invalid bracket maxDaysRemaining: ${b.maxDaysRemaining}`)
      }
      return {
        maxDaysRemaining: Math.round(b.maxDaysRemaining),
        timeCurve: normalizeTimeCurve(b.timeCurve, 'obligation bracket timeCurve'),
      }
    })
    .sort((a, b) => a.maxDaysRemaining - b.maxDaysRemaining)
}

function normalizeObligationTasks(tasks: ObligationTask[], slices: DomainSlices): ObligationTask[] {
  assertTasksExist(
    tasks.map((t) => t.taskId),
    slices
  )
  const seen = new Set<string>()
  const memberSet = new Set(tasks.map((t) => t.taskId))
  const sorted = [...tasks].sort((a, b) => a.order - b.order)
  return sorted.map((t, idx) => {
    if (seen.has(t.taskId)) {
      throw new Error(`Duplicate taskId "${t.taskId}" in obligation tasks`)
    }
    seen.add(t.taskId)
    const deps = t.dependsOn
      ? [...new Set(t.dependsOn.filter((id) => memberSet.has(id) && id !== t.taskId))]
      : undefined
    return {
      taskId: t.taskId,
      order: idx,
      ...(deps && deps.length > 0 ? { dependsOn: deps } : {}),
    }
  })
}

// --- Anchors, Slots & Anchor Templates ---

export function manageAnchor(
  slices: DomainSlices,
  input: {
    action: 'upsert' | 'delete'
    anchorId?: string
    name?: string
    cascade?: boolean
  }
) {
  const store = slices.anchors.state
  if (input.action === 'delete') {
    const existing = findByIdOrName(store.anchors, input.anchorId, input.name, (a) => a.name)
    if (!existing) {
      throw new Error(`Anchor not found: "${input.anchorId ?? input.name ?? ''}"`)
    }
    const cascade = input.cascade !== false
    store.anchors = store.anchors.filter((a) => a.id !== existing.id)
    if (cascade) {
      store.templates = store.templates.map((tpl) => ({
        ...tpl,
        entries: tpl.entries.filter((e) => e.anchorId !== existing.id),
      }))
      slices.routines.state.routines = slices.routines.state.routines.map((r) => ({
        ...r,
        blockConfigs: r.blockConfigs.map((bc) =>
          bc.anchorId === existing.id ? { ...bc, anchorId: '' } : bc
        ),
      }))
      slices.scheduler.state.confirmedAnchors = slices.scheduler.state.confirmedAnchors.filter(
        (c) => c.anchorId !== existing.id
      )
      slices.scheduler.state.resolveVersion += 1
    }
    return {
      deletedAnchorId: existing.id,
      name: existing.name,
      cleanedReferences: cascade,
      commitMessage: `delete anchor "${existing.name}"`,
    }
  }

  const trimmedName = input.name?.trim()
  const existing = input.anchorId
    ? store.anchors.find((a) => a.id === input.anchorId)
    : undefined

  if (existing) {
    if (!trimmedName) throw new Error('Anchor name cannot be empty')
    const updated: Anchor = { ...existing, name: trimmedName }
    store.anchors = store.anchors.map((a) => (a.id === existing.id ? updated : a))
    slices.scheduler.state.resolveVersion += 1
    return { anchor: updated, created: false, commitMessage: `update anchor "${updated.name}"` }
  }

  if (!trimmedName) throw new Error('Anchor name is required to create an anchor')
  const created: Anchor = {
    id: input.anchorId?.trim() || `a-${crypto.randomUUID().slice(0, 8)}`,
    name: trimmedName,
  }
  store.anchors = [...store.anchors, created]
  slices.scheduler.state.resolveVersion += 1
  return { anchor: created, created: true, commitMessage: `create anchor "${created.name}"` }
}

export function manageSlot(
  slices: DomainSlices,
  input: {
    action: 'upsert' | 'delete'
    slotId?: string
    name?: string
    cascade?: boolean
  }
) {
  const store = slices.anchors.state
  if (input.action === 'delete') {
    const existing = findByIdOrName(store.slots, input.slotId, input.name, (s) => s.name)
    if (!existing) {
      throw new Error(`Slot not found: "${input.slotId ?? input.name ?? ''}"`)
    }
    const cascade = input.cascade !== false
    store.slots = store.slots.filter((s) => s.id !== existing.id)
    if (cascade) {
      store.templates = store.templates.map((tpl) => ({
        ...tpl,
        entries: tpl.entries.map((e) => (e.slotId === existing.id ? { ...e, slotId: '' } : e)),
      }))
      slices.routines.state.routines = slices.routines.state.routines.map((r) => {
        if (!r.taskConfigs) return r
        return {
          ...r,
          taskConfigs: r.taskConfigs.map((tc) => {
            if (!tc.slotWeights || !(existing.id in tc.slotWeights)) return tc
            const { [existing.id]: _dropped, ...rest } = tc.slotWeights
            return {
              ...tc,
              slotWeights: Object.keys(rest).length > 0 ? rest : undefined,
            }
          }),
        }
      })
      slices.scheduler.state.resolveVersion += 1
    }
    return {
      deletedSlotId: existing.id,
      name: existing.name,
      cleanedReferences: cascade,
      commitMessage: `delete slot "${existing.name}"`,
    }
  }

  const trimmedName = input.name?.trim()
  const existing = input.slotId ? store.slots.find((s) => s.id === input.slotId) : undefined

  if (existing) {
    if (!trimmedName) throw new Error('Slot name cannot be empty')
    const updated: Slot = { ...existing, name: trimmedName }
    store.slots = store.slots.map((s) => (s.id === existing.id ? updated : s))
    return { slot: updated, created: false, commitMessage: `update slot "${updated.name}"` }
  }

  if (!trimmedName) throw new Error('Slot name is required to create a slot')
  const created: Slot = {
    id: input.slotId?.trim() || `s-${crypto.randomUUID().slice(0, 8)}`,
    name: trimmedName,
  }
  store.slots = [...store.slots, created]
  return { slot: created, created: true, commitMessage: `create slot "${created.name}"` }
}

export function manageAnchorTemplate(
  slices: DomainSlices,
  input: {
    action: 'upsert' | 'delete'
    templateId?: string
    name?: string
    entries?: { anchorId: string; spikeTime: string | number; slotId?: string }[]
    cascade?: boolean
  }
) {
  const store = slices.anchors.state
  if (input.action === 'delete') {
    const existing = findByIdOrName(store.templates, input.templateId, input.name, (t) => t.name)
    if (!existing) {
      throw new Error(`Anchor template not found: "${input.templateId ?? input.name ?? ''}"`)
    }
    const cascade = input.cascade !== false
    store.templates = store.templates.filter((t) => t.id !== existing.id)
    if (cascade) {
      slices.planner.state.dayPlans = slices.planner.state.dayPlans.map((p) =>
        p.templateId === existing.id ? { ...p, templateId: '' } : p
      )
      slices.scheduler.state.resolveVersion += 1
    }
    return {
      deletedTemplateId: existing.id,
      name: existing.name,
      cleanedReferences: cascade,
      commitMessage: `delete anchor template "${existing.name}"`,
    }
  }

  const normalizeEntries = (
    raw: { anchorId: string; spikeTime: string | number; slotId?: string }[]
  ): AnchorTemplateEntry[] => {
    const anchorIds = new Set(store.anchors.map((a) => a.id))
    const slotIds = new Set(store.slots.map((s) => s.id))
    return raw
      .map((entry) => {
        if (!anchorIds.has(entry.anchorId)) {
          throw new Error(`Anchor not found: "${entry.anchorId}"`)
        }
        const slotId = entry.slotId ?? ''
        if (slotId && !slotIds.has(slotId)) {
          throw new Error(`Slot not found: "${slotId}"`)
        }
        return {
          anchorId: entry.anchorId,
          spikeTime: parseTimeToMinutes(entry.spikeTime),
          slotId,
        }
      })
      .sort((a, b) => a.spikeTime - b.spikeTime)
  }

  const existing = input.templateId
    ? store.templates.find((t) => t.id === input.templateId)
    : undefined

  if (existing) {
    const nextName = input.name !== undefined ? input.name.trim() : existing.name
    if (!nextName) throw new Error('Anchor template name cannot be empty')
    const updated: AnchorTemplate = {
      ...existing,
      name: nextName,
      entries: input.entries !== undefined ? normalizeEntries(input.entries) : existing.entries,
    }
    store.templates = store.templates.map((t) => (t.id === existing.id ? updated : t))
    slices.scheduler.state.resolveVersion += 1
    return {
      template: updated,
      created: false,
      commitMessage: `update anchor template "${updated.name}"`,
    }
  }

  const name = input.name?.trim()
  if (!name) throw new Error('Anchor template name is required')
  const created: AnchorTemplate = {
    id: input.templateId?.trim() || `tpl-${crypto.randomUUID().slice(0, 8)}`,
    name,
    entries: input.entries ? normalizeEntries(input.entries) : [],
  }
  store.templates = [...store.templates, created]
  slices.scheduler.state.resolveVersion += 1
  return {
    template: created,
    created: true,
    commitMessage: `create anchor template "${created.name}"`,
  }
}

// --- Calendar Events & Event Templates ---

function enrichEvent(event: CalendarEvent, slices: DomainSlices) {
  const taskMap = new Map(slices.tasks.state.tasks.map((t) => [t.id, t.title]))
  const planMap = new Map(slices.planner.state.dayPlans.map((p) => [p.id, p.name]))
  return {
    ...event,
    taskTitles: event.taskIds.map((id) => ({ id, title: taskMap.get(id) ?? null })),
    dayPlanOverrideName: event.dayPlanOverride ? (planMap.get(event.dayPlanOverride) ?? null) : null,
    ...(event.dayPlanOverrides
      ? {
          dayPlanOverrideNames: Object.fromEntries(
            Object.entries(event.dayPlanOverrides).map(([d, id]) => [d, planMap.get(id) ?? null])
          ),
        }
      : {}),
  }
}

function validateDayPlanOverrides(
  overrides: Record<string, string>,
  slices: DomainSlices
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [rawDate, planId] of Object.entries(overrides)) {
    const date = assertIsoDate(rawDate, 'dayPlanOverrides date')
    assertDayPlanExists(planId, slices)
    out[date] = planId
  }
  return out
}

export function listEvents(
  slices: DomainSlices,
  input: { fromDate?: string; toDate?: string; search?: string } = {}
) {
  const fromDate = input.fromDate ? assertIsoDate(input.fromDate, 'fromDate') : undefined
  const toDate = input.toDate ? assertIsoDate(input.toDate, 'toDate') : undefined
  const q = input.search?.trim().toLowerCase()

  const events = slices.planner.state.calendarEvents
    .filter((e) => {
      const evEnd = e.endDate ?? e.date
      if (fromDate && evEnd < fromDate) return false
      if (toDate && e.date > toDate) return false
      if (q && !e.name.toLowerCase().includes(q)) return false
      return true
    })
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((e) => enrichEvent(e, slices))

  return {
    events,
    eventTemplates: slices.planner.state.eventTemplates,
  }
}

export interface CreateEventInput {
  name: string
  date: string
  endDate?: string
  templateId?: string
  taskIds?: string[]
  suspendRegular?: boolean
  weightOffset?: number
  dayPlanOverride?: string
  dayPlanOverrides?: Record<string, string>
}

export function createEvent(slices: DomainSlices, input: CreateEventInput) {
  const name = input.name.trim()
  if (!name) throw new Error('Event name cannot be empty')
  const date = assertIsoDate(input.date, 'event date')
  const endDate = input.endDate ? assertIsoDate(input.endDate, 'event endDate') : undefined
  if (endDate && endDate < date) {
    throw new Error(`Event endDate (${endDate}) cannot be before start date (${date})`)
  }

  let tpl: EventTemplate | undefined
  if (input.templateId) {
    tpl = slices.planner.state.eventTemplates.find((t) => t.id === input.templateId)
    if (!tpl) throw new Error(`Event template not found: "${input.templateId}"`)
  }

  const taskIds = input.taskIds !== undefined ? [...new Set(input.taskIds)] : [...(tpl?.taskIds ?? [])]
  assertTasksExist(taskIds, slices)

  const dayPlanOverride =
    input.dayPlanOverride !== undefined ? input.dayPlanOverride : tpl?.dayPlanOverride
  if (dayPlanOverride) {
    assertDayPlanExists(dayPlanOverride, slices)
  }

  const dayPlanOverrides = input.dayPlanOverrides
    ? validateDayPlanOverrides(input.dayPlanOverrides, slices)
    : undefined

  const suspendRegular =
    input.suspendRegular !== undefined ? input.suspendRegular : (tpl?.suspendRegular ?? false)
  const weightOffset =
    input.weightOffset !== undefined ? input.weightOffset : tpl?.weightOffset

  const event: CalendarEvent = {
    id: `ev-${crypto.randomUUID().slice(0, 8)}`,
    name,
    date,
    ...(endDate && endDate !== date ? { endDate } : {}),
    taskIds,
    suspendRegular,
    ...(weightOffset !== undefined ? { weightOffset } : {}),
    ...(dayPlanOverride ? { dayPlanOverride } : {}),
    ...(dayPlanOverrides && Object.keys(dayPlanOverrides).length > 0 ? { dayPlanOverrides } : {}),
    ...(tpl ? { templateId: tpl.id } : {}),
  }

  slices.planner.state.calendarEvents = [...slices.planner.state.calendarEvents, event]
  slices.scheduler.state.resolveVersion += 1
  return {
    event: enrichEvent(event, slices),
    commitMessage: `create event "${event.name}" on ${event.date}`,
  }
}

export interface UpdateEventInput {
  eventId: string
  name?: string
  date?: string
  endDate?: string | null
  taskIds?: string[]
  suspendRegular?: boolean
  weightOffset?: number | null
  dayPlanOverride?: string | null
  dayPlanOverrides?: Record<string, string> | null
  templateId?: string | null
}

export function updateEvent(slices: DomainSlices, input: UpdateEventInput) {
  const idx = slices.planner.state.calendarEvents.findIndex((e) => e.id === input.eventId)
  if (idx === -1) throw new Error(`Event not found: "${input.eventId}"`)

  const existing = slices.planner.state.calendarEvents[idx]
  const next: CalendarEvent = { ...existing }

  if (input.name !== undefined) {
    const trimmed = input.name.trim()
    if (!trimmed) throw new Error('Event name cannot be empty')
    next.name = trimmed
  }
  if (input.date !== undefined) {
    next.date = assertIsoDate(input.date, 'event date')
  }
  if (input.endDate === null) {
    delete next.endDate
  } else if (input.endDate !== undefined) {
    next.endDate = assertIsoDate(input.endDate, 'event endDate')
  }
  if (next.endDate && next.endDate < next.date) {
    throw new Error(`Event endDate (${next.endDate}) cannot be before start date (${next.date})`)
  }
  if (next.endDate === next.date) {
    delete next.endDate
  }

  if (input.taskIds !== undefined) {
    const uniqueIds = [...new Set(input.taskIds)]
    assertTasksExist(uniqueIds, slices)
    next.taskIds = uniqueIds
  }
  if (input.suspendRegular !== undefined) {
    next.suspendRegular = input.suspendRegular
  }
  if (input.weightOffset === null) {
    delete next.weightOffset
  } else if (input.weightOffset !== undefined) {
    next.weightOffset = input.weightOffset
  }
  if (input.dayPlanOverride === null) {
    delete next.dayPlanOverride
  } else if (input.dayPlanOverride !== undefined) {
    assertDayPlanExists(input.dayPlanOverride, slices)
    next.dayPlanOverride = input.dayPlanOverride
  }
  if (input.dayPlanOverrides === null) {
    delete next.dayPlanOverrides
  } else if (input.dayPlanOverrides !== undefined) {
    const validated = validateDayPlanOverrides(input.dayPlanOverrides, slices)
    if (Object.keys(validated).length > 0) next.dayPlanOverrides = validated
    else delete next.dayPlanOverrides
  }
  if (input.templateId === null) {
    delete next.templateId
  } else if (input.templateId !== undefined) {
    if (!slices.planner.state.eventTemplates.some((t) => t.id === input.templateId)) {
      throw new Error(`Event template not found: "${input.templateId}"`)
    }
    next.templateId = input.templateId
  }

  slices.planner.state.calendarEvents = slices.planner.state.calendarEvents.map((e, i) =>
    i === idx ? next : e
  )
  slices.scheduler.state.resolveVersion += 1
  return {
    event: enrichEvent(next, slices),
    commitMessage: `update event "${next.name}"`,
  }
}

export function deleteEvent(
  slices: DomainSlices,
  input: { eventId?: string; name?: string }
) {
  const existing = findByIdOrName(
    slices.planner.state.calendarEvents,
    input.eventId,
    input.name,
    (e) => e.name
  )
  if (!existing) {
    throw new Error(`Event not found: "${input.eventId ?? input.name ?? ''}"`)
  }
  slices.planner.state.calendarEvents = slices.planner.state.calendarEvents.filter(
    (e) => e.id !== existing.id
  )
  slices.scheduler.state.resolveVersion += 1
  return {
    deletedEventId: existing.id,
    name: existing.name,
    commitMessage: `delete event "${existing.name}"`,
  }
}

export function manageEventTemplate(
  slices: DomainSlices,
  input: {
    action: 'upsert' | 'delete'
    templateId?: string
    name?: string
    suspendRegular?: boolean
    weightOffset?: number | null
    taskIds?: string[]
    dayPlanOverride?: string | null
  }
) {
  const store = slices.planner.state
  if (input.action === 'delete') {
    const existing = findByIdOrName(
      store.eventTemplates,
      input.templateId,
      input.name,
      (t) => t.name
    )
    if (!existing) {
      throw new Error(`Event template not found: "${input.templateId ?? input.name ?? ''}"`)
    }
    store.eventTemplates = store.eventTemplates.filter((t) => t.id !== existing.id)
    store.calendarEvents = store.calendarEvents.map((e) => {
      if (e.templateId !== existing.id) return e
      const { templateId: _drop, ...rest } = e
      return rest
    })
    return {
      deletedTemplateId: existing.id,
      name: existing.name,
      commitMessage: `delete event template "${existing.name}"`,
    }
  }

  const existing = input.templateId
    ? store.eventTemplates.find((t) => t.id === input.templateId)
    : undefined

  if (existing) {
    const next: EventTemplate = { ...existing }
    if (input.name !== undefined) {
      const trimmed = input.name.trim()
      if (!trimmed) throw new Error('Event template name cannot be empty')
      next.name = trimmed
    }
    if (input.suspendRegular !== undefined) next.suspendRegular = input.suspendRegular
    if (input.weightOffset === null) delete next.weightOffset
    else if (input.weightOffset !== undefined) next.weightOffset = input.weightOffset
    if (input.taskIds !== undefined) {
      const uniqueIds = [...new Set(input.taskIds)]
      assertTasksExist(uniqueIds, slices)
      next.taskIds = uniqueIds
    }
    if (input.dayPlanOverride === null) delete next.dayPlanOverride
    else if (input.dayPlanOverride !== undefined) {
      assertDayPlanExists(input.dayPlanOverride, slices)
      next.dayPlanOverride = input.dayPlanOverride
    }
    store.eventTemplates = store.eventTemplates.map((t) => (t.id === existing.id ? next : t))
    return {
      eventTemplate: next,
      created: false,
      commitMessage: `update event template "${next.name}"`,
    }
  }

  const name = input.name?.trim()
  if (!name) throw new Error('Event template name is required')
  const taskIds = input.taskIds ? [...new Set(input.taskIds)] : []
  assertTasksExist(taskIds, slices)
  const dayPlanOverride = input.dayPlanOverride ?? undefined
  if (dayPlanOverride) assertDayPlanExists(dayPlanOverride, slices)

  const created: EventTemplate = {
    id: input.templateId?.trim() || `evtpl-${crypto.randomUUID().slice(0, 8)}`,
    name,
    suspendRegular: input.suspendRegular ?? false,
    ...(input.weightOffset !== null && input.weightOffset !== undefined
      ? { weightOffset: input.weightOffset }
      : {}),
    taskIds,
    ...(dayPlanOverride ? { dayPlanOverride } : {}),
  }
  store.eventTemplates = [...store.eventTemplates, created]
  return {
    eventTemplate: created,
    created: true,
    commitMessage: `create event template "${created.name}"`,
  }
}

// --- Day Plans & Week Plan ---

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export function manageDayPlan(
  slices: DomainSlices,
  input: {
    action: 'list' | 'upsert' | 'delete'
    dayPlanId?: string
    name?: string
    templateId?: string
    routineIds?: string[]
    cascade?: boolean
  }
) {
  const store = slices.planner.state
  if (input.action === 'list') {
    const tplMap = new Map(slices.anchors.state.templates.map((t) => [t.id, t.name]))
    const routineMap = new Map(slices.routines.state.routines.map((r) => [r.id, r.name]))
    return {
      dayPlans: store.dayPlans.map((p) => ({
        ...p,
        templateName: tplMap.get(p.templateId) ?? null,
        routines: p.routineIds.map((id) => ({ id, name: routineMap.get(id) ?? null })),
      })),
      weekPlan: Object.fromEntries(
        WEEKDAY_NAMES.map((dayName, idx) => {
          const id = store.weekPlan.days[idx] ?? ''
          const plan = store.dayPlans.find((p) => p.id === id)
          return [idx, { dayName, dayPlanId: id || null, dayPlanName: plan?.name ?? null }]
        })
      ),
    }
  }

  if (input.action === 'delete') {
    const existing = findByIdOrName(store.dayPlans, input.dayPlanId, input.name, (p) => p.name)
    if (!existing) {
      throw new Error(`Day plan not found: "${input.dayPlanId ?? input.name ?? ''}"`)
    }
    const cascade = input.cascade !== false
    store.dayPlans = store.dayPlans.filter((p) => p.id !== existing.id)
    if (cascade) {
      const nextDays: Record<number, string> = {}
      for (const [k, v] of Object.entries(store.weekPlan.days)) {
        if (v !== existing.id) nextDays[Number(k)] = v
      }
      store.weekPlan = { days: nextDays }
      store.calendarEvents = store.calendarEvents.map((e) => {
        const next: CalendarEvent = { ...e }
        if (next.dayPlanOverride === existing.id) delete next.dayPlanOverride
        if (next.dayPlanOverrides) {
          const filtered = Object.fromEntries(
            Object.entries(next.dayPlanOverrides).filter(([, v]) => v !== existing.id)
          )
          if (Object.keys(filtered).length > 0) next.dayPlanOverrides = filtered
          else delete next.dayPlanOverrides
        }
        return next
      })
      store.eventTemplates = store.eventTemplates.map((t) => {
        if (t.dayPlanOverride !== existing.id) return t
        const { dayPlanOverride: _drop, ...rest } = t
        return rest
      })
      slices.scheduler.state.resolveVersion += 1
    }
    return {
      deletedDayPlanId: existing.id,
      name: existing.name,
      cleanedReferences: cascade,
      commitMessage: `delete day plan "${existing.name}"`,
    }
  }

  const assertRefs = (templateId: string, routineIds: string[]) => {
    if (templateId && !slices.anchors.state.templates.some((t) => t.id === templateId)) {
      throw new Error(`Anchor template not found: "${templateId}"`)
    }
    const validRoutines = new Set(slices.routines.state.routines.map((r) => r.id))
    for (const rid of routineIds) {
      if (!validRoutines.has(rid)) throw new Error(`Routine not found: "${rid}"`)
    }
  }

  const existing = input.dayPlanId
    ? store.dayPlans.find((p) => p.id === input.dayPlanId)
    : undefined

  if (existing) {
    const nextName = input.name !== undefined ? input.name.trim() : existing.name
    if (!nextName) throw new Error('Day plan name cannot be empty')
    const nextTemplateId = input.templateId !== undefined ? input.templateId : existing.templateId
    const nextRoutineIds =
      input.routineIds !== undefined ? [...new Set(input.routineIds)] : existing.routineIds
    assertRefs(nextTemplateId, nextRoutineIds)
    const updated: DayPlan = {
      ...existing,
      name: nextName,
      templateId: nextTemplateId,
      routineIds: nextRoutineIds,
    }
    store.dayPlans = store.dayPlans.map((p) => (p.id === existing.id ? updated : p))
    slices.scheduler.state.resolveVersion += 1
    return { dayPlan: updated, created: false, commitMessage: `update day plan "${updated.name}"` }
  }

  const name = input.name?.trim()
  if (!name) throw new Error('Day plan name is required')
  const templateId = input.templateId ?? ''
  const routineIds = input.routineIds ? [...new Set(input.routineIds)] : []
  assertRefs(templateId, routineIds)

  const created: DayPlan = {
    id: input.dayPlanId?.trim() || `dp-${crypto.randomUUID().slice(0, 8)}`,
    name,
    templateId,
    routineIds,
  }
  store.dayPlans = [...store.dayPlans, created]
  slices.scheduler.state.resolveVersion += 1
  return { dayPlan: created, created: true, commitMessage: `create day plan "${created.name}"` }
}

export function setWeekPlan(
  slices: DomainSlices,
  input: {
    dayOfWeek?: number
    dayPlanId?: string | null
    days?: Record<string, string | null>
  }
) {
  const nextDays: Record<number, string> = { ...slices.planner.state.weekPlan.days }
  const updates: Array<[number, string | null]> = []

  if (input.dayOfWeek !== undefined) {
    if (!Number.isInteger(input.dayOfWeek) || input.dayOfWeek < 0 || input.dayOfWeek > 6) {
      throw new Error(`Invalid dayOfWeek: ${input.dayOfWeek} (expected 0=Sunday..6=Saturday)`)
    }
    updates.push([input.dayOfWeek, input.dayPlanId ?? null])
  }

  if (input.days) {
    for (const [rawDay, pid] of Object.entries(input.days)) {
      const d = Number(rawDay)
      if (!Number.isInteger(d) || d < 0 || d > 6) {
        throw new Error(`Invalid weekday key "${rawDay}" (expected 0=Sunday..6=Saturday)`)
      }
      updates.push([d, pid])
    }
  }

  if (updates.length === 0) {
    throw new Error('Provide dayOfWeek + dayPlanId, or a days map (0=Sunday..6=Saturday).')
  }

  for (const [day, pid] of updates) {
    if (pid === null || pid === '') {
      delete nextDays[day]
    } else {
      assertDayPlanExists(pid, slices)
      nextDays[day] = pid
    }
  }

  slices.planner.state.weekPlan = { days: nextDays }
  slices.scheduler.state.resolveVersion += 1
  return {
    weekPlan: nextDays,
    commitMessage: `update week plan (${updates.length} day${updates.length === 1 ? '' : 's'})`,
  }
}

// --- Obligations ---

function enrichObligation(ob: Obligation, slices: DomainSlices, refDate: string) {
  const taskMap = new Map(slices.tasks.state.tasks.map((t) => [t.id, t.title]))
  const blockMap = new Map(slices.blocks.state.blocks.map((b) => [b.id, b.name]))
  const resolvedDeadline = resolveObligationDeadline(ob, refDate)
  const daysRemaining = resolvedDeadline
    ? Math.max(
        0,
        Math.ceil(
          (new Date(resolvedDeadline).getTime() - new Date(refDate).getTime()) / 86400000
        )
      )
    : null
  const activeBracket =
    ob.enabled && ob.weightBrackets.length > 0
      ? (getActiveBracket(ob.weightBrackets, daysRemaining ?? 999) ?? null)
      : null
  const doneKeys = slices.obligations.state.doneTasks.filter((k) =>
    k.startsWith(`obligation:${ob.id}:`)
  )
  return {
    ...ob,
    tasks: ob.tasks.map((t) => ({ ...t, taskTitle: taskMap.get(t.taskId) ?? null })),
    ...(ob.blockIds
      ? { blocks: ob.blockIds.map((id) => ({ id, name: blockMap.get(id) ?? null })) }
      : {}),
    resolvedDeadline: resolvedDeadline ?? null,
    daysRemaining,
    activeBracket,
    doneKeys,
  }
}

export function listObligations(
  slices: DomainSlices,
  input: { enabledOnly?: boolean; search?: string; date?: string; timezone?: string } = {}
) {
  const refDate = input.date
    ? assertIsoDate(input.date, 'date')
    : (slices.scheduler.state.debugDateOverride ?? getNowInTimezone(input.timezone).dateStr)
  const q = input.search?.trim().toLowerCase()

  return {
    referenceDate: refDate,
    obligations: slices.obligations.state.obligations
      .filter((o) => {
        if (input.enabledOnly && !o.enabled) return false
        if (q && !o.name.toLowerCase().includes(q)) return false
        return true
      })
      .map((o) => enrichObligation(o, slices, refDate)),
  }
}

export interface CreateObligationInput {
  name: string
  tasks?: ObligationTask[]
  blockIds?: string[]
  deadline?: string
  startDate?: string
  weightBrackets?: WeightBracket[]
  recurrence?: ObligationRecurrence
  recurrenceMonth?: number
  recurrenceDayOfMonth?: number
  monthlyType?: MonthlyRecurrenceType
  recurrenceWeekOfMonth?: WeekOfMonthSelection
  recurrenceDayOfWeek?: DayOfWeekSelection
  enabled?: boolean
}

export function createObligation(slices: DomainSlices, input: CreateObligationInput) {
  const name = input.name.trim()
  if (!name) throw new Error('Obligation name cannot be empty')
  const tasks = input.tasks ? normalizeObligationTasks(input.tasks, slices) : []
  const blockIds = input.blockIds ? [...new Set(input.blockIds)] : undefined
  if (blockIds) assertBlocksExist(blockIds, slices)
  const deadline = input.deadline ? assertIsoDate(input.deadline, 'obligation deadline') : undefined
  const startDate = input.startDate
    ? assertIsoDate(input.startDate, 'obligation startDate')
    : undefined
  const weightBrackets = input.weightBrackets ? normalizeBrackets(input.weightBrackets) : []

  const ob: Obligation = {
    id: `ob-${crypto.randomUUID().slice(0, 8)}`,
    name,
    tasks,
    ...(blockIds && blockIds.length > 0 ? { blockIds } : {}),
    ...(deadline ? { deadline } : {}),
    ...(startDate ? { startDate } : {}),
    weightBrackets,
    recurrence: input.recurrence ?? 'one-time',
    ...(input.recurrenceMonth !== undefined ? { recurrenceMonth: input.recurrenceMonth } : {}),
    ...(input.recurrenceDayOfMonth !== undefined
      ? { recurrenceDayOfMonth: input.recurrenceDayOfMonth }
      : {}),
    ...(input.monthlyType ? { monthlyType: input.monthlyType } : {}),
    ...(input.recurrenceWeekOfMonth ? { recurrenceWeekOfMonth: input.recurrenceWeekOfMonth } : {}),
    ...(input.recurrenceDayOfWeek ? { recurrenceDayOfWeek: input.recurrenceDayOfWeek } : {}),
    enabled: input.enabled ?? true,
  }

  slices.obligations.state.obligations = [...slices.obligations.state.obligations, ob]
  slices.scheduler.state.resolveVersion += 1
  return {
    obligation: enrichObligation(ob, slices, getNowInTimezone().dateStr),
    commitMessage: `create obligation "${ob.name}"`,
  }
}

export interface UpdateObligationInput {
  obligationId: string
  name?: string
  tasks?: ObligationTask[]
  blockIds?: string[] | null
  deadline?: string | null
  startDate?: string | null
  weightBrackets?: WeightBracket[]
  recurrence?: ObligationRecurrence
  recurrenceMonth?: number | null
  recurrenceDayOfMonth?: number | null
  monthlyType?: MonthlyRecurrenceType | null
  recurrenceWeekOfMonth?: WeekOfMonthSelection | null
  recurrenceDayOfWeek?: DayOfWeekSelection | null
  enabled?: boolean
}

export function updateObligation(slices: DomainSlices, input: UpdateObligationInput) {
  const idx = slices.obligations.state.obligations.findIndex((o) => o.id === input.obligationId)
  if (idx === -1) throw new Error(`Obligation not found: "${input.obligationId}"`)

  const existing = slices.obligations.state.obligations[idx]
  const next: Obligation = { ...existing }

  if (input.name !== undefined) {
    const trimmed = input.name.trim()
    if (!trimmed) throw new Error('Obligation name cannot be empty')
    next.name = trimmed
  }
  if (input.tasks !== undefined) next.tasks = normalizeObligationTasks(input.tasks, slices)
  if (input.blockIds === null) delete next.blockIds
  else if (input.blockIds !== undefined) {
    const unique = [...new Set(input.blockIds)]
    assertBlocksExist(unique, slices)
    if (unique.length > 0) next.blockIds = unique
    else delete next.blockIds
  }
  if (input.deadline === null) delete next.deadline
  else if (input.deadline !== undefined) next.deadline = assertIsoDate(input.deadline, 'obligation deadline')
  if (input.startDate === null) delete next.startDate
  else if (input.startDate !== undefined) next.startDate = assertIsoDate(input.startDate, 'obligation startDate')
  if (input.weightBrackets !== undefined) next.weightBrackets = normalizeBrackets(input.weightBrackets)
  if (input.recurrence !== undefined) next.recurrence = input.recurrence
  if (input.recurrenceMonth === null) delete next.recurrenceMonth
  else if (input.recurrenceMonth !== undefined) next.recurrenceMonth = input.recurrenceMonth
  if (input.recurrenceDayOfMonth === null) delete next.recurrenceDayOfMonth
  else if (input.recurrenceDayOfMonth !== undefined) next.recurrenceDayOfMonth = input.recurrenceDayOfMonth
  if (input.monthlyType === null) delete next.monthlyType
  else if (input.monthlyType !== undefined) next.monthlyType = input.monthlyType
  if (input.recurrenceWeekOfMonth === null) delete next.recurrenceWeekOfMonth
  else if (input.recurrenceWeekOfMonth !== undefined) next.recurrenceWeekOfMonth = input.recurrenceWeekOfMonth
  if (input.recurrenceDayOfWeek === null) delete next.recurrenceDayOfWeek
  else if (input.recurrenceDayOfWeek !== undefined) next.recurrenceDayOfWeek = input.recurrenceDayOfWeek
  if (input.enabled !== undefined) next.enabled = input.enabled

  slices.obligations.state.obligations = slices.obligations.state.obligations.map((o, i) =>
    i === idx ? next : o
  )
  slices.scheduler.state.resolveVersion += 1
  return {
    obligation: enrichObligation(next, slices, getNowInTimezone().dateStr),
    commitMessage: `update obligation "${next.name}"`,
  }
}

export function deleteObligation(
  slices: DomainSlices,
  input: { obligationId?: string; name?: string; cascade?: boolean }
) {
  const existing = findByIdOrName(
    slices.obligations.state.obligations,
    input.obligationId,
    input.name,
    (o) => o.name
  )
  if (!existing) {
    throw new Error(`Obligation not found: "${input.obligationId ?? input.name ?? ''}"`)
  }
  const cascade = input.cascade !== false
  slices.obligations.state.obligations = slices.obligations.state.obligations.filter(
    (o) => o.id !== existing.id
  )
  if (cascade) {
    slices.obligations.state.doneTasks = slices.obligations.state.doneTasks.filter(
      (k) => !k.startsWith(`obligation:${existing.id}:`)
    )
  }
  slices.scheduler.state.resolveVersion += 1
  return {
    deletedObligationId: existing.id,
    name: existing.name,
    cleanedReferences: cascade,
    commitMessage: `delete obligation "${existing.name}"`,
  }
}

export function clearObligationDone(
  slices: DomainSlices,
  input: { obligationId?: string; name?: string; all?: boolean }
) {
  if (input.all) {
    const clearedCount = slices.obligations.state.doneTasks.length
    slices.obligations.state.doneTasks = []
    slices.scheduler.state.resolveVersion += 1
    return { clearedCount, commitMessage: `clear all obligation done markers (${clearedCount})` }
  }
  const existing = findByIdOrName(
    slices.obligations.state.obligations,
    input.obligationId,
    input.name,
    (o) => o.name
  )
  if (!existing) {
    throw new Error('Provide obligationId/name, or set all=true to clear obligation done markers.')
  }
  const before = slices.obligations.state.doneTasks.length
  slices.obligations.state.doneTasks = slices.obligations.state.doneTasks.filter(
    (k) => !k.startsWith(`obligation:${existing.id}:`)
  )
  const clearedCount = before - slices.obligations.state.doneTasks.length
  slices.scheduler.state.resolveVersion += 1
  return {
    obligationId: existing.id,
    name: existing.name,
    clearedCount,
    commitMessage: `clear done markers for obligation "${existing.name}"`,
  }
}

// --- Recovery Plans ---

function enrichRecoveryPlan(plan: RecoveryPlan, slices: DomainSlices) {
  const taskMap = new Map(slices.tasks.state.tasks.map((t) => [t.id, t.title]))
  const blockMap = new Map(slices.blocks.state.blocks.map((b) => [b.id, b.name]))
  const doneKeys = slices.scheduler.state.doneTasks.filter((k) =>
    k.startsWith(`recovery:${plan.id}:`)
  )
  return {
    ...plan,
    tasks: plan.taskIds.map((id) => ({ id, title: taskMap.get(id) ?? null })),
    blocks: plan.blockIds.map((id) => ({ id, name: blockMap.get(id) ?? null })),
    doneKeys,
  }
}

export function listRecoveryPlans(
  slices: DomainSlices,
  input: { triggeredOnly?: boolean; search?: string } = {}
) {
  const q = input.search?.trim().toLowerCase()
  return {
    recoveryPlans: slices.recovery.state.plans
      .filter((p) => {
        if (input.triggeredOnly && !p.triggered) return false
        if (q && !p.name.toLowerCase().includes(q)) return false
        return true
      })
      .map((p) => enrichRecoveryPlan(p, slices)),
  }
}

export interface CreateRecoveryPlanInput {
  name: string
  taskIds?: string[]
  blockIds?: string[]
  triggerType?: TriggerType
  autoCondition?: AutoTriggerCondition
  baseTimeCurve?: TimeWeight[]
  growthRate?: number
  saturationLimit?: number
  triggered?: boolean
  triggeredAt?: string
}

export function createRecoveryPlan(slices: DomainSlices, input: CreateRecoveryPlanInput) {
  const name = input.name.trim()
  if (!name) throw new Error('Recovery plan name cannot be empty')
  const taskIds = input.taskIds ? [...new Set(input.taskIds)] : []
  const blockIds = input.blockIds ? [...new Set(input.blockIds)] : []
  assertTasksExist(taskIds, slices)
  assertBlocksExist(blockIds, slices)
  if (input.autoCondition) {
    assertTasksExist([input.autoCondition.taskId], slices)
  }

  const triggered = input.triggered ?? false
  const triggeredAt = triggered
    ? (input.triggeredAt ? assertIsoDate(input.triggeredAt, 'triggeredAt') : getNowInTimezone().dateStr)
    : undefined

  const plan: RecoveryPlan = {
    id: `rec-${crypto.randomUUID().slice(0, 8)}`,
    name,
    taskIds,
    blockIds,
    triggerType: input.triggerType ?? 'manual',
    ...(input.autoCondition ? { autoCondition: input.autoCondition } : {}),
    baseTimeCurve: input.baseTimeCurve
      ? normalizeTimeCurve(input.baseTimeCurve, 'recovery baseTimeCurve')
      : [],
    growthRate: input.growthRate ?? 0.5,
    saturationLimit: input.saturationLimit ?? 1000,
    triggered,
    ...(triggeredAt ? { triggeredAt } : {}),
  }

  slices.recovery.state.plans = [...slices.recovery.state.plans, plan]
  slices.scheduler.state.resolveVersion += 1
  return {
    recoveryPlan: enrichRecoveryPlan(plan, slices),
    commitMessage: `create recovery plan "${plan.name}"`,
  }
}

export interface UpdateRecoveryPlanInput {
  planId: string
  name?: string
  taskIds?: string[]
  blockIds?: string[]
  triggerType?: TriggerType
  autoCondition?: AutoTriggerCondition | null
  baseTimeCurve?: TimeWeight[]
  growthRate?: number
  saturationLimit?: number
  triggered?: boolean
  triggeredAt?: string | null
}

export function updateRecoveryPlan(slices: DomainSlices, input: UpdateRecoveryPlanInput) {
  const idx = slices.recovery.state.plans.findIndex((p) => p.id === input.planId)
  if (idx === -1) throw new Error(`Recovery plan not found: "${input.planId}"`)

  const existing = slices.recovery.state.plans[idx]
  const next: RecoveryPlan = { ...existing }

  if (input.name !== undefined) {
    const trimmed = input.name.trim()
    if (!trimmed) throw new Error('Recovery plan name cannot be empty')
    next.name = trimmed
  }
  if (input.taskIds !== undefined) {
    const unique = [...new Set(input.taskIds)]
    assertTasksExist(unique, slices)
    next.taskIds = unique
  }
  if (input.blockIds !== undefined) {
    const unique = [...new Set(input.blockIds)]
    assertBlocksExist(unique, slices)
    next.blockIds = unique
  }
  if (input.triggerType !== undefined) next.triggerType = input.triggerType
  if (input.autoCondition === null) delete next.autoCondition
  else if (input.autoCondition !== undefined) {
    assertTasksExist([input.autoCondition.taskId], slices)
    next.autoCondition = input.autoCondition
  }
  if (input.baseTimeCurve !== undefined) {
    next.baseTimeCurve = normalizeTimeCurve(input.baseTimeCurve, 'recovery baseTimeCurve')
  }
  if (input.growthRate !== undefined) next.growthRate = input.growthRate
  if (input.saturationLimit !== undefined) next.saturationLimit = input.saturationLimit
  if (input.triggered !== undefined) {
    next.triggered = input.triggered
    if (!input.triggered && input.triggeredAt === undefined) {
      delete next.triggeredAt
    } else if (input.triggered && !next.triggeredAt && input.triggeredAt === undefined) {
      next.triggeredAt = getNowInTimezone().dateStr
    }
  }
  if (input.triggeredAt === null) delete next.triggeredAt
  else if (input.triggeredAt !== undefined) {
    next.triggeredAt = assertIsoDate(input.triggeredAt, 'triggeredAt')
  }

  slices.recovery.state.plans = slices.recovery.state.plans.map((p, i) => (i === idx ? next : p))
  slices.scheduler.state.resolveVersion += 1
  return {
    recoveryPlan: enrichRecoveryPlan(next, slices),
    commitMessage: `update recovery plan "${next.name}"`,
  }
}

export function deleteRecoveryPlan(
  slices: DomainSlices,
  input: { planId?: string; planName?: string; cascade?: boolean }
) {
  const existing = findByIdOrName(
    slices.recovery.state.plans,
    input.planId,
    input.planName,
    (p) => p.name
  )
  if (!existing) {
    throw new Error(`Recovery plan not found: "${input.planId ?? input.planName ?? ''}"`)
  }
  const cascade = input.cascade !== false
  slices.recovery.state.plans = slices.recovery.state.plans.filter((p) => p.id !== existing.id)
  if (cascade) {
    slices.scheduler.state.doneTasks = slices.scheduler.state.doneTasks.filter(
      (k) => !k.startsWith(`recovery:${existing.id}:`)
    )
  }
  slices.scheduler.state.resolveVersion += 1
  return {
    deletedPlanId: existing.id,
    name: existing.name,
    cleanedReferences: cascade,
    commitMessage: `delete recovery plan "${existing.name}"`,
  }
}

export function clearRecoveryDone(
  slices: DomainSlices,
  input: { planId?: string; planName?: string; all?: boolean }
) {
  if (input.all) {
    const before = slices.scheduler.state.doneTasks.length
    slices.scheduler.state.doneTasks = slices.scheduler.state.doneTasks.filter(
      (k) => !k.startsWith('recovery:')
    )
    const clearedCount = before - slices.scheduler.state.doneTasks.length
    slices.scheduler.state.resolveVersion += 1
    return { clearedCount, commitMessage: `clear all recovery done markers (${clearedCount})` }
  }
  const existing = findByIdOrName(
    slices.recovery.state.plans,
    input.planId,
    input.planName,
    (p) => p.name
  )
  if (!existing) {
    throw new Error('Provide planId/planName, or set all=true to clear recovery done markers.')
  }
  const before = slices.scheduler.state.doneTasks.length
  slices.scheduler.state.doneTasks = slices.scheduler.state.doneTasks.filter(
    (k) => !k.startsWith(`recovery:${existing.id}:`)
  )
  const clearedCount = before - slices.scheduler.state.doneTasks.length
  slices.scheduler.state.resolveVersion += 1
  return {
    planId: existing.id,
    name: existing.name,
    clearedCount,
    commitMessage: `clear done markers for recovery plan "${existing.name}"`,
  }
}

// --- Rot Track ---

export function listRotEntries(
  slices: DomainSlices,
  input: { lastNDays?: number; fromDate?: string; toDate?: string } = {}
) {
  const fromDate = input.fromDate ? assertIsoDate(input.fromDate, 'fromDate') : undefined
  const toDate = input.toDate ? assertIsoDate(input.toDate, 'toDate') : undefined
  const taskMap = new Map(slices.tasks.state.tasks.map((t) => [t.id, t.title]))

  const cutoffMs =
    input.lastNDays !== undefined ? Date.now() - input.lastNDays * 86400000 : undefined

  const entries = [...slices.rot.state.entries]
    .filter((e) => {
      if (cutoffMs !== undefined && new Date(e.date).getTime() < cutoffMs) return false
      if (fromDate && e.date < fromDate) return false
      if (toDate && e.date > toDate) return false
      return true
    })
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((e) => ({
      ...e,
      ...(e.startTime !== undefined ? { startFormatted: formatTime(e.startTime) } : {}),
      ...(e.endTime !== undefined ? { endFormatted: formatTime(e.endTime) } : {}),
      suspendedTaskTitles: e.suspendedTaskIds.map((id) => ({
        id,
        title: taskMap.get(id) ?? null,
      })),
    }))

  return {
    count: entries.length,
    entries,
  }
}

export function manageRotEntry(
  slices: DomainSlices,
  input: {
    action: 'add' | 'update' | 'delete'
    entryId?: string
    date?: string
    startTime?: string | number | null
    endTime?: string | number | null
    suspendedTaskIds?: string[]
    note?: string | null
    timezone?: string
  }
) {
  const store = slices.rot.state
  if (input.action === 'delete') {
    if (!input.entryId) throw new Error('entryId is required to delete a rot entry')
    const existing = store.entries.find((e) => e.id === input.entryId)
    if (!existing) throw new Error(`Rot entry not found: "${input.entryId}"`)
    store.entries = store.entries.filter((e) => e.id !== existing.id)
    return {
      deletedEntryId: existing.id,
      date: existing.date,
      commitMessage: `delete rot entry on ${existing.date}`,
    }
  }

  if (input.action === 'update') {
    if (!input.entryId) throw new Error('entryId is required to update a rot entry')
    const idx = store.entries.findIndex((e) => e.id === input.entryId)
    if (idx === -1) throw new Error(`Rot entry not found: "${input.entryId}"`)
    const existing = store.entries[idx]
    const next: RotEntry = { ...existing }
    if (input.date !== undefined) next.date = assertIsoDate(input.date, 'rot entry date')
    if (input.startTime === null) delete next.startTime
    else if (input.startTime !== undefined) next.startTime = parseTimeToMinutes(input.startTime)
    if (input.endTime === null) delete next.endTime
    else if (input.endTime !== undefined) next.endTime = parseTimeToMinutes(input.endTime)
    if (input.suspendedTaskIds !== undefined) {
      const unique = [...new Set(input.suspendedTaskIds)]
      assertTasksExist(unique, slices)
      next.suspendedTaskIds = unique
    }
    if (input.note === null) delete next.note
    else if (input.note !== undefined) {
      const trimmedNote = input.note.trim()
      if (trimmedNote) next.note = trimmedNote
      else delete next.note
    }

    store.entries = store.entries.map((e, i) => (i === idx ? next : e))
    return { entry: next, commitMessage: `update rot entry on ${next.date}` }
  }

  const date = input.date
    ? assertIsoDate(input.date, 'rot entry date')
    : getNowInTimezone(input.timezone).dateStr
  const suspendedTaskIds = input.suspendedTaskIds ? [...new Set(input.suspendedTaskIds)] : []
  assertTasksExist(suspendedTaskIds, slices)
  const startTime =
    input.startTime !== null && input.startTime !== undefined
      ? parseTimeToMinutes(input.startTime)
      : undefined
  const endTime =
    input.endTime !== null && input.endTime !== undefined
      ? parseTimeToMinutes(input.endTime)
      : undefined
  const note = input.note?.trim() || undefined

  const entry: RotEntry = {
    id: `rot-${crypto.randomUUID().slice(0, 8)}`,
    date,
    ...(startTime !== undefined ? { startTime } : {}),
    ...(endTime !== undefined ? { endTime } : {}),
    suspendedTaskIds,
    ...(note ? { note } : {}),
  }
  store.entries = [...store.entries, entry]
  return { entry, commitMessage: `add rot entry on ${entry.date}` }
}
