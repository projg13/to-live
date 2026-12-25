import crypto from 'node:crypto'
import { formatTime } from '../src/types/anchor.ts'
import { resolveObligationDeadline } from '../src/types/obligation.ts'
import type { AdhocTask, DaySchedule, ScheduledItem } from '../src/types/scheduler.ts'
import { getDateStr, getDayOfWeek, makeInstanceKey, solveDay } from '../src/engine/solver.ts'
import { createCookingSequencer, createSequencerValueModel } from '../src/engine/sequencer.ts'
import { defaultValueModel, type DomainCatalog, type ValueModel } from '../src/engine/valueModel.ts'
import type { DomainSlices } from './operations.ts'

export function parseTimeToMinutes(value: string | number, maxMinutes = 1439): number {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0 || value > maxMinutes) {
      throw new Error(`Invalid time minutes: ${value} (expected 0..${maxMinutes})`)
    }
    return Math.round(value)
  }

  const trimmed = value.trim()
  const ampm = /^(\d{1,2}):(\d{2})\s*(am|pm)$/i.exec(trimmed)
  if (ampm) {
    let h = Number(ampm[1])
    const m = Number(ampm[2])
    const period = ampm[3].toLowerCase()
    if (h < 1 || h > 12 || m < 0 || m > 59) {
      throw new Error(`Invalid 12h time string: "${value}"`)
    }
    if (period === 'pm' && h !== 12) h += 12
    if (period === 'am' && h === 12) h = 0
    return h * 60 + m
  }

  const military = /^(\d{1,2}):(\d{2})$/.exec(trimmed)
  if (military) {
    const h = Number(military[1])
    const m = Number(military[2])
    if (h < 0 || h > 23 || m < 0 || m > 59) {
      throw new Error(`Invalid 24h time string: "${value}"`)
    }
    return h * 60 + m
  }

  throw new Error(`Unrecognized time format "${value}". Use "HH:MM", "H:MM AM/PM", or minutes (0..${maxMinutes}).`)
}

export function getNowInTimezone(timezone?: string): { dateStr: string; minutes: number } {
  const tz = timezone?.trim() || process.env.TO_LIVE_TIMEZONE?.trim()
  const now = new Date()
  if (!tz) {
    const y = now.getFullYear()
    const m = String(now.getMonth() + 1).padStart(2, '0')
    const d = String(now.getDate()).padStart(2, '0')
    return {
      dateStr: `${y}-${m}-${d}`,
      minutes: now.getHours() * 60 + now.getMinutes(),
    }
  }

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
  const dateStr = `${get('year')}-${get('month')}-${get('day')}`
  const minutes = Number(get('hour')) * 60 + Number(get('minute'))
  return { dateStr, minutes }
}

function buildDomainCatalog(slices: DomainSlices): DomainCatalog {
  return {
    tasks: structuredClone(slices.tasks.state.tasks),
    anchors: structuredClone(slices.anchors.state.anchors),
    templates: structuredClone(slices.anchors.state.templates),
    blocks: structuredClone(slices.blocks.state.blocks),
    routines: structuredClone(slices.routines.state.routines),
    obligations: structuredClone(slices.obligations.state.obligations),
    recoveryPlans: structuredClone(slices.recovery.state.plans),
    dayPlans: structuredClone(slices.planner.state.dayPlans),
    weekPlan: { ...slices.planner.state.weekPlan.days },
    calendarEvents: structuredClone(slices.planner.state.calendarEvents),
  }
}

function computeOverflowCutoff(
  dayIndex: number,
  catalog: DomainCatalog,
  baseDate: string
): number {
  let overflowCutoff = 1440
  if (dayIndex < 6) {
    const nextDateStr = getDateStr(dayIndex + 1, baseDate)
    const nextDayOfWeek = getDayOfWeek(nextDateStr)
    const nextEvent = catalog.calendarEvents.find((e) => {
      if (e.date === nextDateStr) return true
      if (e.endDate && nextDateStr >= e.date && nextDateStr <= e.endDate) return true
      return false
    })
    let nextDayPlanId = ''
    if (nextEvent?.dayPlanOverrides?.[nextDateStr]) {
      nextDayPlanId = nextEvent.dayPlanOverrides[nextDateStr]
    } else if (nextEvent?.dayPlanOverride) {
      nextDayPlanId = nextEvent.dayPlanOverride
    } else {
      nextDayPlanId = catalog.weekPlan[nextDayOfWeek] ?? ''
    }
    const nextDayPlan = catalog.dayPlans.find((p) => p.id === nextDayPlanId)
    const nextTemplate = nextDayPlan?.templateId
      ? catalog.templates.find((t) => t.id === nextDayPlan.templateId)
      : catalog.templates[0]
    if (nextTemplate && nextTemplate.entries.length > 0) {
      const nextFirstAnchor = Math.min(...nextTemplate.entries.map((e) => e.spikeTime))
      overflowCutoff = 1440 + nextFirstAnchor
    }
  }
  return overflowCutoff
}

function resolveModel(catalog: DomainCatalog): ValueModel<unknown> {
  if (catalog.routines.some((r) => r.sequencerId === 'cooking-sequencer')) {
    const cookSeq = createCookingSequencer({
      buyGroceriesTaskId: 't-groceries',
      foodPrepTaskId: 't-prep',
      cookMealTaskId: 't-cook-meal',
      quickBitesTaskId: 't-quick-bites',
      prepExpiryMinutes: 3 * 1440,
      groceryUsesPerRun: 2,
      mealsPerPrep: 2,
    })
    return createSequencerValueModel({ 'cooking-sequencer': cookSeq }) as ValueModel<unknown>
  }
  return defaultValueModel as unknown as ValueModel<unknown>
}

function solveDayAt(
  slices: DomainSlices,
  dayIndex: number,
  baseDate: string,
  nowMinutes: number
): DaySchedule {
  const catalog = buildDomainCatalog(slices)
  const model = resolveModel(catalog)
  const sched = slices.scheduler.state

  const today = baseDate
  const yesterday = getDateStr(-1, baseDate)
  const currentMonth = today.slice(0, 7)
  const triggeredRecoveryIds = new Set(
    catalog.recoveryPlans.filter((p) => p.triggered).map((p) => p.id)
  )

  const freshDoneTasks = sched.doneTasks.filter((key) => {
    const colonIdx = key.lastIndexOf(':')
    if (colonIdx === -1) return false
    const suffix = key.slice(colonIdx + 1)
    if (key.startsWith('recovery:')) {
      const planId = key.split(':')[1]
      if (triggeredRecoveryIds.has(planId)) return true
    }
    if (key.startsWith('obligation:')) return false
    return suffix === today || suffix === yesterday || suffix === currentMonth
  })

  const activeDeadlines = new Set<string>()
  for (const ob of catalog.obligations) {
    if (!ob.enabled) continue
    const dl = resolveObligationDeadline(ob, today)
    if (dl) activeDeadlines.add(dl)
  }
  const freshObligationDone = slices.obligations.state.doneTasks.filter((key) => {
    const lastColon = key.lastIndexOf(':')
    if (lastColon === -1) return false
    return activeDeadlines.has(key.slice(lastColon + 1))
  })

  const dateStr = getDateStr(dayIndex, baseDate)
  const dayOfWeek = getDayOfWeek(dateStr)
  const overflowCutoff = computeOverflowCutoff(dayIndex, catalog, baseDate)

  return solveDay(
    {
      dayIndex,
      dateStr,
      dayOfWeek,
      nowMinutes: dayIndex === 0 ? nowMinutes : -1,
      overflowCutoff,
      lastDoneAt: sched.lastDoneAt[dayIndex],
    },
    catalog,
    {
      confirmedAnchors: sched.confirmedAnchors,
      adhocTasks: sched.adhocTasks,
      skippedTaskIds: [...sched.skippedTaskIds, ...sched.postponedTasks],
      doneTasks: freshDoneTasks,
      obligationDoneTasks: freshObligationDone,
      weightOffsets: sched.weightOffsets,
      committedTasks: sched.committedTasks,
    },
    model,
    sched.debugMode
  )
}

function formatItemView(
  item: ScheduledItem,
  slices: DomainSlices,
  dateStr: string
) {
  const isDone =
    item.source === 'obligation'
      ? slices.obligations.state.doneTasks.some((dk) => dk.startsWith(item.instanceKey + ':'))
      : slices.scheduler.state.doneTasks.some(
          (dk) => dk === `${item.instanceKey}:${dateStr}` || dk.startsWith(item.instanceKey + ':')
        )
  const committedAt = slices.scheduler.state.committedTasks[item.instanceKey]

  return {
    instanceKey: item.instanceKey,
    taskId: item.taskId,
    title: item.title,
    startMinutes: item.startMinutes,
    endMinutes: item.endMinutes,
    durationMinutes: item.endMinutes - item.startMinutes,
    startFormatted: formatTime(item.startMinutes),
    endFormatted: formatTime(item.endMinutes),
    source: item.source,
    sourceName: item.sourceName ?? null,
    weight: Math.round(item.weight),
    isBackground: item.isBackground,
    isDone,
    committedAtMinutes: committedAt ?? null,
    committedAtFormatted: committedAt !== undefined ? formatTime(committedAt) : null,
    ...(item.expiryTime !== undefined
      ? { expiryFormatted: formatTime(item.expiryTime) }
      : {}),
    ...(item.shrunkFromMinutes !== undefined
      ? { shrunkFromMinutes: item.shrunkFromMinutes }
      : {}),
  }
}

export function getSchedule(
  slices: DomainSlices,
  input: {
    dayOffset?: number
    daysCount?: number
    date?: string
    timeMinutes?: string | number
    timezone?: string
  } = {}
) {
  const startOffset = input.dayOffset ?? 0
  const count = Math.min(7, Math.max(1, input.daysCount ?? 1))

  const explicitDate = input.date?.trim() || slices.scheduler.state.debugDateOverride
  const needsTodayDate = !explicitDate
  const needsTodayMinutes = startOffset === 0
  const nowInfo =
    needsTodayDate || (needsTodayMinutes && input.timeMinutes === undefined && slices.scheduler.state.debugTimeOverride === null)
      ? getNowInTimezone(input.timezone)
      : null

  const baseDate = explicitDate || nowInfo!.dateStr
  const nowMinutes = needsTodayMinutes
    ? input.timeMinutes !== undefined
      ? parseTimeToMinutes(input.timeMinutes)
      : (slices.scheduler.state.debugTimeOverride ?? nowInfo!.minutes)
    : -1

  const days = []
  for (let i = 0; i < count; i++) {
    const dayIdx = startOffset + i
    const solved = solveDayAt(slices, dayIdx, baseDate, dayIdx === 0 ? nowMinutes : -1)
    const completedForDay = slices.scheduler.state.doneItems.filter((d) => d.day === dayIdx)
    days.push({
      dayOffset: dayIdx,
      date: solved.date,
      dayPlanId: solved.dayPlanId,
      dayPlanName: solved.dayPlanName,
      resolvedAnchors: solved.resolvedAnchors.map((a) => ({
        anchorId: a.anchorId,
        anchorName: a.anchorName,
        idealTimeMinutes: a.idealTime,
        idealTimeFormatted: formatTime(a.idealTime),
        actualTimeMinutes: a.actualTime,
        actualTimeFormatted: formatTime(a.actualTime),
      })),
      items: solved.items.map((item) => formatItemView(item, slices, solved.date)),
      completedItems: completedForDay.map((item) => ({
        instanceKey: item.instanceKey,
        taskId: item.taskId,
        title: item.title,
        startFormatted: formatTime(item.startMinutes),
        endFormatted: formatTime(item.endMinutes),
      })),
      overflowItems: solved.overflowItems.map((item) =>
        formatItemView(item, slices, solved.date)
      ),
      diagnostics: solved.diagnostics ?? [],
    })
  }

  return {
    referenceDate: baseDate,
    referenceTimeMinutes: startOffset === 0 ? nowMinutes : null,
    referenceTimeFormatted: startOffset === 0 ? formatTime(nowMinutes) : null,
    days,
  }
}

export function addAdhocTask(
  slices: DomainSlices,
  input: {
    title: string
    startTime: string | number
    durationMinutes?: number
    weight?: number
    dayOffset?: number
    fixedEndTime?: string | number
  }
) {
  const title = input.title.trim()
  if (!title) throw new Error('Ad-hoc task title cannot be empty')
  const startMinutes = parseTimeToMinutes(input.startTime)
  const fixedEndMinutes =
    input.fixedEndTime !== undefined ? parseTimeToMinutes(input.fixedEndTime, 2880) : undefined

  const task: AdhocTask = {
    id: `adhoc-${crypto.randomUUID()}`,
    title,
    durationMinutes: input.durationMinutes ?? 30,
    startTime: startMinutes,
    ...(fixedEndMinutes !== undefined ? { fixedEndTime: fixedEndMinutes } : {}),
    day: input.dayOffset ?? 0,
    weight: input.weight ?? 150,
  }

  slices.scheduler.state.adhocTasks = [...slices.scheduler.state.adhocTasks, task]
  slices.scheduler.state.resolveVersion += 1

  return {
    adhocTask: {
      ...task,
      startFormatted: formatTime(task.startTime),
      ...(task.fixedEndTime !== undefined
        ? { fixedEndFormatted: formatTime(task.fixedEndTime) }
        : {}),
    },
    commitMessage: `add ad-hoc task "${task.title}"`,
  }
}

export function createAdhocFromTask(
  slices: DomainSlices,
  input: {
    taskId?: string
    taskTitle?: string
    instanceKey?: string
    startTime?: string | number
    title?: string
    durationMinutes?: number
    weight?: number
    dayOffset?: number
    sourceDayOffset?: number
    fixedEndTime?: string | number
    timezone?: string
  }
) {
  if (!input.instanceKey && !input.taskId && !input.taskTitle) {
    throw new Error('Provide taskId, taskTitle, or instanceKey to create an ad-hoc task from a task')
  }

  const targetDay = input.dayOffset ?? 0
  const sourceDay = input.sourceDayOffset ?? targetDay
  let resolvedItem: ScheduledItem | undefined

  const matchTaskTemplate = () => {
    if (input.taskId) {
      const byId = slices.tasks.state.tasks.find((t) => t.id === input.taskId)
      if (byId) return byId
    }
    if (input.taskTitle) {
      const q = input.taskTitle.trim().toLowerCase()
      return (
        slices.tasks.state.tasks.find((t) => t.title.toLowerCase() === q) ??
        slices.tasks.state.tasks.find((t) => t.title.toLowerCase().includes(q))
      )
    }
    return undefined
  }

  const tpl = input.instanceKey ? undefined : matchTaskTemplate()

  if (!tpl) {
    const needsClock = sourceDay === 0 && slices.scheduler.state.debugTimeOverride === null
    const nowInfo = getNowInTimezone(input.timezone)
    const baseDate = slices.scheduler.state.debugDateOverride || nowInfo.dateStr
    const refMinutes = needsClock
      ? nowInfo.minutes
      : sourceDay === 0
      ? (slices.scheduler.state.debugTimeOverride ?? 0)
      : -1
    const solved = solveDayAt(slices, sourceDay, baseDate, refMinutes)

    if (input.instanceKey) {
      resolvedItem = solved.items.find((i) => i.instanceKey === input.instanceKey)
    } else if (input.taskId) {
      resolvedItem = solved.items.find((i) => i.taskId === input.taskId)
    } else if (input.taskTitle) {
      const q = input.taskTitle.trim().toLowerCase()
      resolvedItem =
        solved.items.find((i) => i.title.toLowerCase() === q) ??
        solved.items.find((i) => i.title.toLowerCase().includes(q))
    }

    if (!resolvedItem) {
      throw new Error(
        `No task template or scheduled item matched "${input.instanceKey ?? input.taskTitle ?? input.taskId}"`
      )
    }
  }

  let startTimeInput: string | number
  if (input.startTime !== undefined) {
    startTimeInput = input.startTime
  } else if (resolvedItem && targetDay > 0) {
    startTimeInput = resolvedItem.startMinutes
  } else if (targetDay === 0) {
    startTimeInput =
      slices.scheduler.state.debugTimeOverride ?? getNowInTimezone(input.timezone).minutes
  } else {
    throw new Error(
      'startTime is required when creating an ad-hoc task from a template on a future day (dayOffset > 0)'
    )
  }

  const derivedTitle =
    input.title?.trim() ||
    (tpl ? tpl.title : `${resolvedItem!.title} (ad-hoc)`)
  const derivedDuration =
    input.durationMinutes ??
    (tpl ? tpl.durationMinutes || 30 : Math.max(1, resolvedItem!.endMinutes - resolvedItem!.startMinutes))
  const derivedWeight =
    input.weight ??
    (tpl ? (tpl.weight || 100) * 2 : Math.round(resolvedItem!.weight))
  const derivedFixedEnd =
    input.fixedEndTime !== undefined
      ? input.fixedEndTime
      : tpl?.knobs?.hasFixedEndTime && tpl.fixedEndTime !== undefined
      ? tpl.fixedEndTime
      : undefined

  const created = addAdhocTask(slices, {
    title: derivedTitle,
    startTime: startTimeInput,
    durationMinutes: derivedDuration,
    weight: derivedWeight,
    dayOffset: targetDay,
    ...(derivedFixedEnd !== undefined ? { fixedEndTime: derivedFixedEnd } : {}),
  })

  return {
    ...created,
    sourceKind: tpl ? ('task-template' as const) : ('scheduled-item' as const),
    sourceId: tpl ? tpl.id : resolvedItem!.instanceKey,
    commitMessage: `create ad-hoc task "${created.adhocTask.title}" from ${tpl ? 'template' : 'scheduled item'}`,
  }
}

export function updateAdhocTask(
  slices: DomainSlices,
  input: {
    adhocId: string
    title?: string
    startTime?: string | number
    durationMinutes?: number
    weight?: number
    dayOffset?: number
    fixedEndTime?: string | number | null
  }
) {
  const idx = slices.scheduler.state.adhocTasks.findIndex((t) => t.id === input.adhocId)
  if (idx === -1) throw new Error(`Ad-hoc task not found: "${input.adhocId}"`)

  const existing = slices.scheduler.state.adhocTasks[idx]
  const next: AdhocTask = { ...existing }
  if (input.title !== undefined) {
    const trimmed = input.title.trim()
    if (!trimmed) throw new Error('Ad-hoc task title cannot be empty')
    next.title = trimmed
  }
  if (input.startTime !== undefined) next.startTime = parseTimeToMinutes(input.startTime)
  if (input.durationMinutes !== undefined) next.durationMinutes = input.durationMinutes
  if (input.weight !== undefined) next.weight = input.weight
  if (input.dayOffset !== undefined) next.day = input.dayOffset
  if (input.fixedEndTime === null) delete next.fixedEndTime
  else if (input.fixedEndTime !== undefined) {
    next.fixedEndTime = parseTimeToMinutes(input.fixedEndTime, 2880)
  }

  slices.scheduler.state.adhocTasks = slices.scheduler.state.adhocTasks.map((t, i) =>
    i === idx ? next : t
  )
  slices.scheduler.state.resolveVersion += 1
  return {
    adhocTask: { ...next, startFormatted: formatTime(next.startTime) },
    commitMessage: `update ad-hoc task "${next.title}"`,
  }
}

export function removeAdhocTask(slices: DomainSlices, input: { adhocId: string }) {
  const existing = slices.scheduler.state.adhocTasks.find((t) => t.id === input.adhocId)
  if (!existing) throw new Error(`Ad-hoc task not found: "${input.adhocId}"`)
  slices.scheduler.state.adhocTasks = slices.scheduler.state.adhocTasks.filter(
    (t) => t.id !== input.adhocId
  )
  slices.scheduler.state.resolveVersion += 1
  return {
    removedAdhocId: input.adhocId,
    title: existing.title,
    commitMessage: `remove ad-hoc task "${existing.title}"`,
  }
}

export function resolveScheduledTarget(
  slices: DomainSlices,
  input: {
    instanceKey?: string
    taskTitle?: string
    taskId?: string
    dayOffset?: number
    timezone?: string
  },
  actionLabel: string
) {
  if (!input.instanceKey && !input.taskTitle && !input.taskId) {
    throw new Error(`Provide instanceKey, taskTitle, or taskId to ${actionLabel}`)
  }

  const nowInfo = getNowInTimezone(input.timezone)
  const baseDate = slices.scheduler.state.debugDateOverride || nowInfo.dateStr
  const nowMinutes = slices.scheduler.state.debugTimeOverride ?? nowInfo.minutes
  const dayIdx = input.dayOffset ?? 0
  const solved = solveDayAt(slices, dayIdx, baseDate, nowMinutes)

  let target: ScheduledItem | undefined
  if (input.instanceKey) {
    target = solved.items.find((i) => i.instanceKey === input.instanceKey)
  } else if (input.taskId) {
    target = solved.items.find((i) => i.taskId === input.taskId)
  } else if (input.taskTitle) {
    const q = input.taskTitle.trim().toLowerCase()
    target =
      solved.items.find((i) => i.title.toLowerCase() === q) ??
      solved.items.find((i) => i.title.toLowerCase().includes(q))
  }

  if (!target && !input.instanceKey) {
    throw new Error(
      `No scheduled item matched "${input.taskTitle ?? input.taskId}" on ${solved.date}`
    )
  }

  return {
    target,
    instanceKey: target?.instanceKey ?? input.instanceKey!,
    dateStr: solved.date,
    nowMinutes,
    dayIdx,
  }
}

export function markTaskDone(
  slices: DomainSlices,
  input: {
    instanceKey?: string
    taskTitle?: string
    taskId?: string
    doneAtTime?: string | number
    dayOffset?: number
    timezone?: string
  }
) {
  const { target, instanceKey, dateStr, nowMinutes, dayIdx } = resolveScheduledTarget(
    slices,
    input,
    'mark a task done'
  )
  let completionKey = `${instanceKey}:${dateStr}`

  if (target && target.source === 'obligation' && target.sourceId) {
    const matchingOb = slices.obligations.state.obligations.find(
      (o) => o.id === target!.sourceId
    )
    if (matchingOb && matchingOb.recurrence !== 'one-time') {
      const resolvedDeadline = resolveObligationDeadline(matchingOb, dateStr)
      if (resolvedDeadline) {
        completionKey = `${instanceKey}:${resolvedDeadline}`
      }
    }
    slices.obligations.state.doneTasks = [
      ...slices.obligations.state.doneTasks.filter((k) => k !== completionKey),
      completionKey,
    ]
  } else {
    slices.scheduler.state.doneTasks = [
      ...slices.scheduler.state.doneTasks.filter((k) => k !== completionKey),
      completionKey,
    ]
    if (target) {
      slices.scheduler.state.doneItems = [
        ...slices.scheduler.state.doneItems.filter((d) => d.instanceKey !== instanceKey),
        target,
      ]
    }
  }

  const doneMinutes =
    input.doneAtTime !== undefined
      ? parseTimeToMinutes(input.doneAtTime)
      : (target ? Math.min(1439, nowMinutes) : nowMinutes)

  const { [instanceKey]: _removedCommit, ...remainingCommits } =
    slices.scheduler.state.committedTasks
  slices.scheduler.state.committedTasks = remainingCommits
  slices.scheduler.state.lastDoneAt = {
    ...slices.scheduler.state.lastDoneAt,
    [dayIdx]: doneMinutes,
  }
  slices.scheduler.state.resolveVersion += 1

  if (target && target.source === 'recovery' && target.sourceId) {
    const plan = slices.recovery.state.plans.find((p) => p.id === target!.sourceId)
    if (plan) {
      const allTaskIds = [...plan.taskIds]
      for (const blockId of plan.blockIds) {
        const blk = slices.blocks.state.blocks.find((b) => b.id === blockId)
        if (blk) {
          for (const entry of blk.entries) allTaskIds.push(entry.taskId)
        }
      }
      const allDone = allTaskIds.every((tid) => {
        const recKey = makeInstanceKey('recovery', plan.id, '', tid)
        return slices.scheduler.state.doneTasks.some((dk) => dk.startsWith(recKey + ':'))
      })
      if (allDone) {
        slices.recovery.state.plans = slices.recovery.state.plans.map((p) =>
          p.id === plan.id ? { ...p, triggered: false, triggeredAt: undefined } : p
        )
      }
    }
  }

  return {
    markedDone: {
      instanceKey,
      title: target?.title ?? instanceKey,
      completionKey,
      doneAtMinutes: doneMinutes,
      doneAtFormatted: formatTime(doneMinutes),
    },
    commitMessage: `mark "${target?.title ?? instanceKey}" done`,
  }
}

export function unmarkTaskDone(slices: DomainSlices, input: { instanceKey: string }) {
  if (input.instanceKey.startsWith('obligation:')) {
    slices.obligations.state.doneTasks = slices.obligations.state.doneTasks.filter(
      (k) => !k.startsWith(input.instanceKey + ':')
    )
  }
  slices.scheduler.state.doneTasks = slices.scheduler.state.doneTasks.filter(
    (k) => !k.startsWith(input.instanceKey + ':')
  )
  slices.scheduler.state.doneItems = slices.scheduler.state.doneItems.filter(
    (d) => d.instanceKey !== input.instanceKey
  )
  slices.scheduler.state.resolveVersion += 1
  return {
    unmarkedInstanceKey: input.instanceKey,
    commitMessage: `unmark "${input.instanceKey}" done`,
  }
}

export function skipOrUnskipTask(
  slices: DomainSlices,
  input: { taskId?: string; taskTitle?: string; unskip?: boolean }
) {
  let task = input.taskId
    ? slices.tasks.state.tasks.find((t) => t.id === input.taskId)
    : undefined
  if (!task && input.taskTitle) {
    const q = input.taskTitle.trim().toLowerCase()
    task =
      slices.tasks.state.tasks.find((t) => t.title.toLowerCase() === q) ??
      slices.tasks.state.tasks.find((t) => t.title.toLowerCase().includes(q))
  }
  if (!task) {
    throw new Error(`Task not found: "${input.taskId ?? input.taskTitle ?? ''}"`)
  }

  if (input.unskip) {
    slices.scheduler.state.skippedTaskIds = slices.scheduler.state.skippedTaskIds.filter(
      (id) => id !== task!.id
    )
    slices.scheduler.state.resolveVersion += 1
    return {
      taskId: task.id,
      title: task.title,
      skipped: false,
      commitMessage: `unskip task "${task.title}"`,
    }
  }

  const toSkip = [task.id]
  const collectDescendants = (parentId: string) => {
    for (const child of slices.tasks.state.tasks.filter((t) => t.parentId === parentId)) {
      if (!toSkip.includes(child.id)) {
        toSkip.push(child.id)
        collectDescendants(child.id)
      }
    }
  }
  collectDescendants(task.id)

  slices.scheduler.state.skippedTaskIds = [
    ...new Set([...slices.scheduler.state.skippedTaskIds, ...toSkip]),
  ]
  slices.scheduler.state.resolveVersion += 1
  return {
    taskId: task.id,
    title: task.title,
    skippedIds: toSkip,
    skipped: true,
    commitMessage: `skip task "${task.title}"`,
  }
}

export function confirmAnchor(
  slices: DomainSlices,
  input: {
    anchorId?: string
    anchorName?: string
    actualTime: string | number
    dayOffset?: number
  }
) {
  let anchor = input.anchorId
    ? slices.anchors.state.anchors.find((a) => a.id === input.anchorId)
    : undefined
  if (!anchor && input.anchorName) {
    const q = input.anchorName.trim().toLowerCase()
    anchor =
      slices.anchors.state.anchors.find((a) => a.name.toLowerCase() === q) ??
      slices.anchors.state.anchors.find((a) => a.name.toLowerCase().includes(q))
  }
  if (!anchor) {
    throw new Error(`Anchor not found: "${input.anchorId ?? input.anchorName ?? ''}"`)
  }

  const actualMinutes = parseTimeToMinutes(input.actualTime)
  const day = input.dayOffset ?? 0
  slices.scheduler.state.confirmedAnchors = [
    ...slices.scheduler.state.confirmedAnchors.filter(
      (c) => !(c.anchorId === anchor!.id && c.day === day)
    ),
    { anchorId: anchor.id, actualTime: actualMinutes, day },
  ]
  slices.scheduler.state.resolveVersion += 1

  return {
    anchorId: anchor.id,
    anchorName: anchor.name,
    dayOffset: day,
    actualTimeMinutes: actualMinutes,
    actualTimeFormatted: formatTime(actualMinutes),
    commitMessage: `confirm anchor "${anchor.name}" at ${formatTime(actualMinutes)}`,
  }
}

export function triggerOrResolveRecovery(
  slices: DomainSlices,
  input: { planId?: string; planName?: string; resolve?: boolean; timezone?: string }
) {
  let plan = input.planId
    ? slices.recovery.state.plans.find((p) => p.id === input.planId)
    : undefined
  if (!plan && input.planName) {
    const q = input.planName.trim().toLowerCase()
    plan =
      slices.recovery.state.plans.find((p) => p.name.toLowerCase() === q) ??
      slices.recovery.state.plans.find((p) => p.name.toLowerCase().includes(q))
  }
  if (!plan) {
    throw new Error(`Recovery plan not found: "${input.planId ?? input.planName ?? ''}"`)
  }

  const triggered = !input.resolve
  const today = getNowInTimezone(input.timezone).dateStr
  slices.recovery.state.plans = slices.recovery.state.plans.map((p) =>
    p.id === plan!.id
      ? { ...p, triggered, triggeredAt: triggered ? today : undefined }
      : p
  )
  slices.scheduler.state.resolveVersion += 1

  return {
    planId: plan.id,
    planName: plan.name,
    triggered,
    commitMessage: `${triggered ? 'trigger' : 'resolve'} recovery plan "${plan.name}"`,
  }
}

export function commitTask(
  slices: DomainSlices,
  input: {
    instanceKey?: string
    taskTitle?: string
    taskId?: string
    atTime?: string | number
    dayOffset?: number
    timezone?: string
  }
) {
  const { target, instanceKey, nowMinutes } = resolveScheduledTarget(
    slices,
    input,
    'commit/pin a task'
  )
  const atMinutes =
    input.atTime !== undefined ? parseTimeToMinutes(input.atTime) : nowMinutes

  slices.scheduler.state.committedTasks = {
    ...slices.scheduler.state.committedTasks,
    [instanceKey]: atMinutes,
  }
  slices.scheduler.state.lastCommitTime = atMinutes
  slices.scheduler.state.resolveVersion += 1

  return {
    committed: {
      instanceKey,
      title: target?.title ?? instanceKey,
      atMinutes,
      atFormatted: formatTime(atMinutes),
    },
    lastCommitTime: atMinutes,
    lastCommitFormatted: formatTime(atMinutes),
    commitMessage: `commit/pin "${target?.title ?? instanceKey}" at ${formatTime(atMinutes)}`,
  }
}

export function uncommitTask(
  slices: DomainSlices,
  input: {
    instanceKey?: string
    taskTitle?: string
    taskId?: string
    all?: boolean
    dayOffset?: number
    timezone?: string
  } = {}
) {
  if (input.all) {
    const count = Object.keys(slices.scheduler.state.committedTasks).length
    slices.scheduler.state.committedTasks = {}
    slices.scheduler.state.resolveVersion += 1
    return {
      uncommittedKeys: count,
      commitMessage: `clear all ${count} committed task pins`,
    }
  }

  let keyToDrop = input.instanceKey
  let label = input.instanceKey

  if (!keyToDrop && !input.taskTitle && !input.taskId) {
    const keys = Object.keys(slices.scheduler.state.committedTasks)
    if (keys.length === 1) {
      keyToDrop = keys[0]
      label = keys[0]
    }
  }

  if (!keyToDrop) {
    const resolved = resolveScheduledTarget(slices, input, 'uncommit a task')
    keyToDrop = resolved.instanceKey
    label = resolved.target?.title ?? resolved.instanceKey
  }

  const { [keyToDrop]: removedTime, ...rest } = slices.scheduler.state.committedTasks
  if (removedTime === undefined) {
    throw new Error(`No committed pin found for "${label}"`)
  }
  slices.scheduler.state.committedTasks = rest
  slices.scheduler.state.resolveVersion += 1

  return {
    uncommittedInstanceKey: keyToDrop,
    commitMessage: `uncommit "${label}"`,
  }
}

function applyRecalibration(
  slices: DomainSlices,
  minutes: number,
  dayIdx: number,
  nextDebugTimeOverride: number | null,
  timezone?: string
) {
  const nowInfo = getNowInTimezone(timezone)
  const baseDate = slices.scheduler.state.debugDateOverride || nowInfo.dateStr
  slices.scheduler.state.debugTimeOverride = nextDebugTimeOverride
  slices.scheduler.state.lastDoneAt = {
    ...slices.scheduler.state.lastDoneAt,
    [dayIdx]: minutes,
  }
  slices.scheduler.state.resolveVersion += 1

  const solved = solveDayAt(slices, dayIdx, baseDate, minutes)
  return {
    dayOffset: dayIdx,
    date: solved.date,
    recalculatedFromMinutes: minutes,
    recalculatedFromFormatted: formatTime(minutes),
    debugTimeOverride: nextDebugTimeOverride,
    items: solved.items.map((item) => formatItemView(item, slices, solved.date)),
    overflowItems: solved.overflowItems.map((item) =>
      formatItemView(item, slices, solved.date)
    ),
    diagnostics: solved.diagnostics ?? [],
  }
}

export function recalculateSchedule(
  slices: DomainSlices,
  input: {
    timeMinutes?: string | number
    clearTimeOverride?: boolean
    dayOffset?: number
    timezone?: string
  } = {}
) {
  const dayIdx = input.dayOffset ?? 0
  const nowInfo = getNowInTimezone(input.timezone)
  const hasExplicitTime = input.timeMinutes !== undefined
  const targetMinutes = hasExplicitTime
    ? parseTimeToMinutes(input.timeMinutes!)
    : nowInfo.minutes
  const nextDebugOverride =
    hasExplicitTime && !input.clearTimeOverride ? targetMinutes : null

  const solvedView = applyRecalibration(
    slices,
    targetMinutes,
    dayIdx,
    nextDebugOverride,
    input.timezone
  )

  return {
    ...solvedView,
    commitMessage: `recalculate schedule from ${formatTime(targetMinutes)}`,
  }
}

export function goToPin(
  slices: DomainSlices,
  input: { dayOffset?: number; timezone?: string } = {}
) {
  const activeCommits = Object.entries(slices.scheduler.state.committedTasks)
  const activeCommitTime = activeCommits[0]?.[1]
  const commitTime = activeCommitTime ?? slices.scheduler.state.lastCommitTime ?? null
  if (commitTime === null) {
    throw new Error(
      'No pinned/committed time is saved yet. Use commit_task on an active task first.'
    )
  }

  const dayIdx = input.dayOffset ?? 0
  const solvedView = applyRecalibration(
    slices,
    commitTime,
    dayIdx,
    commitTime,
    input.timezone
  )

  return {
    ...solvedView,
    pinnedAtMinutes: commitTime,
    pinnedAtFormatted: formatTime(commitTime),
    committedTasks: slices.scheduler.state.committedTasks,
    commitMessage: `go to pin (${formatTime(commitTime)}) and recalculate`,
  }
}

export function listScheduleOverview(slices: DomainSlices) {
  return {
    dayPlans: slices.planner.state.dayPlans,
    weekPlan: slices.planner.state.weekPlan,
    calendarEvents: slices.planner.state.calendarEvents,
    eventTemplates: slices.planner.state.eventTemplates,
    obligations: slices.obligations.state.obligations,
    obligationDoneTasks: slices.obligations.state.doneTasks,
    recoveryPlans: slices.recovery.state.plans,
    rotEntries: slices.rot.state.entries,
    adhocTasks: slices.scheduler.state.adhocTasks,
    confirmedAnchors: slices.scheduler.state.confirmedAnchors,
    skippedTaskIds: slices.scheduler.state.skippedTaskIds,
    postponedTasks: slices.scheduler.state.postponedTasks,
    weightOffsets: slices.scheduler.state.weightOffsets,
    committedTasks: slices.scheduler.state.committedTasks,
    lastCommitTime: slices.scheduler.state.lastCommitTime,
    lastDoneAt: slices.scheduler.state.lastDoneAt,
    debugDateOverride: slices.scheduler.state.debugDateOverride,
    debugTimeOverride: slices.scheduler.state.debugTimeOverride,
  }
}

export function unconfirmAnchor(
  slices: DomainSlices,
  input: {
    anchorId?: string
    anchorName?: string
    dayOffset?: number
    all?: boolean
  } = {}
) {
  if (input.all) {
    const clearedCount = slices.scheduler.state.confirmedAnchors.length
    slices.scheduler.state.confirmedAnchors = []
    slices.scheduler.state.resolveVersion += 1
    return {
      clearedCount,
      commitMessage: `clear all confirmed anchors (${clearedCount})`,
    }
  }

  let anchor = input.anchorId
    ? slices.anchors.state.anchors.find((a) => a.id === input.anchorId)
    : undefined
  if (!anchor && input.anchorName) {
    const q = input.anchorName.trim().toLowerCase()
    anchor =
      slices.anchors.state.anchors.find((a) => a.name.toLowerCase() === q) ??
      slices.anchors.state.anchors.find((a) => a.name.toLowerCase().includes(q))
  }
  if (!anchor) {
    throw new Error(
      `Provide anchorId/anchorName, or set all=true to clear confirmed anchors.`
    )
  }

  const day = input.dayOffset ?? 0
  const before = slices.scheduler.state.confirmedAnchors.length
  slices.scheduler.state.confirmedAnchors = slices.scheduler.state.confirmedAnchors.filter(
    (c) => !(c.anchorId === anchor!.id && c.day === day)
  )
  const removed = before - slices.scheduler.state.confirmedAnchors.length
  slices.scheduler.state.resolveVersion += 1

  return {
    anchorId: anchor.id,
    anchorName: anchor.name,
    dayOffset: day,
    removed,
    commitMessage: `unconfirm anchor "${anchor.name}" for day ${day}`,
  }
}

export function setWeightOffset(
  slices: DomainSlices,
  input: {
    instanceKey?: string
    taskTitle?: string
    taskId?: string
    offset: number | null
    dayOffset?: number
    timezone?: string
  }
) {
  const { target, instanceKey } = resolveScheduledTarget(
    slices,
    input,
    'adjust weight offset for a task'
  )
  const label = target?.title ?? instanceKey

  if (input.offset === null || input.offset === 0) {
    const { [instanceKey]: _removed, ...rest } = slices.scheduler.state.weightOffsets
    slices.scheduler.state.weightOffsets = rest
    slices.scheduler.state.resolveVersion += 1
    return {
      instanceKey,
      title: label,
      weightOffset: 0,
      cleared: true,
      commitMessage: `clear weight offset for "${label}"`,
    }
  }

  slices.scheduler.state.weightOffsets = {
    ...slices.scheduler.state.weightOffsets,
    [instanceKey]: input.offset,
  }
  slices.scheduler.state.resolveVersion += 1
  return {
    instanceKey,
    title: label,
    weightOffset: input.offset,
    cleared: false,
    commitMessage: `set weight offset ${input.offset >= 0 ? '+' : ''}${input.offset} for "${label}"`,
  }
}

export function setDebugDateOverride(
  slices: DomainSlices,
  input: { date: string | null }
) {
  if (input.date === null || input.date.trim() === '') {
    slices.scheduler.state.debugDateOverride = null
    slices.scheduler.state.resolveVersion += 1
    return {
      debugDateOverride: null,
      commitMessage: 'clear debug date override',
    }
  }
  const trimmed = input.date.trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new Error(`Invalid date "${input.date}" (expected YYYY-MM-DD)`)
  }
  slices.scheduler.state.debugDateOverride = trimmed
  slices.scheduler.state.resolveVersion += 1
  return {
    debugDateOverride: trimmed,
    commitMessage: `set debug date override to ${trimmed}`,
  }
}

export function resetSchedule(
  slices: DomainSlices,
  input: { confirm: boolean }
) {
  if (!input.confirm) {
    throw new Error('reset_schedule clears all active schedule runtime state; pass confirm=true to proceed.')
  }
  slices.scheduler.state.schedule = null
  slices.scheduler.state.confirmedAnchors = []
  slices.scheduler.state.adhocTasks = []
  slices.scheduler.state.skippedTaskIds = []
  slices.scheduler.state.doneTasks = []
  slices.scheduler.state.doneItems = []
  slices.scheduler.state.postponedTasks = []
  slices.scheduler.state.weightOffsets = {}
  slices.scheduler.state.committedTasks = {}
  slices.scheduler.state.lastCommitTime = null
  slices.scheduler.state.lastDoneAt = {}
  slices.scheduler.state.resolveVersion += 1
  return {
    reset: true,
    commitMessage: 'reset schedule runtime state',
  }
}
