import crypto from 'node:crypto'
import type { Task, TaskAlterEgo, TaskKnobs, TaskLink, WeightPoint } from '../src/types/task.ts'
import { assertValidBlockDag, type Block, type BlockEntry } from '../src/types/block.ts'
import type {
  Routine,
  RoutineBlockConfig,
  RoutineTaskConfig,
  SlotWeightPoint,
} from '../src/types/routine.ts'
import type { Anchor, AnchorTemplate, Slot } from '../src/types/anchor.ts'
import type { CalendarEvent, DayPlan, EventTemplate, WeekPlan } from '../src/types/planner.ts'
import type { Obligation } from '../src/types/obligation.ts'
import type { RecoveryPlan } from '../src/types/recovery.ts'
import type { RotEntry } from '../src/types/rot.ts'
import type {
  AdhocTask,
  AnchorConfirmation,
  ScheduledItem,
  WeekSchedule,
} from '../src/types/scheduler.ts'
import {
  type MenuDataState,
  createDefaultMenuDataState,
  normalizeMenuPersistedState,
} from '../src/engine/kitchenStateOps.ts'
import {
  type LoadedStateEnvelope,
  type ZustandPersisted,
  readZustandSlice,
  writeZustandSlice,
} from './stateStore.ts'

export const STORE_KEYS = {
  tasks: 'to-live-tasks',
  blocks: 'to-live-blocks',
  routines: 'to-live-routines',
  anchors: 'to-live-anchors',
  planner: 'to-live-planner',
  obligations: 'to-live-obligations',
  recovery: 'to-live-recovery',
  rot: 'to-live-rot',
  scheduler: 'to-live-scheduler',
  menu: 'to-live-menu',
} as const

interface TasksSliceState {
  tasks: Task[]
}

interface BlocksSliceState {
  blocks: Block[]
}

interface RoutinesSliceState {
  routines: Routine[]
}

interface AnchorsSliceState {
  anchors: Anchor[]
  slots: Slot[]
  templates: AnchorTemplate[]
}

interface PlannerSliceState {
  dayPlans: DayPlan[]
  weekPlan: WeekPlan
  calendarEvents: CalendarEvent[]
  eventTemplates: EventTemplate[]
}

export interface ObligationsSliceState {
  obligations: Obligation[]
  doneTasks: string[]
}

export interface RecoverySliceState {
  plans: RecoveryPlan[]
}

export interface RotSliceState {
  entries: RotEntry[]
}

export interface SchedulerSliceState {
  schedule: WeekSchedule | null
  confirmedAnchors: AnchorConfirmation[]
  adhocTasks: AdhocTask[]
  skippedTaskIds: string[]
  doneTasks: string[]
  doneItems: ScheduledItem[]
  postponedTasks: string[]
  lastDoneAt: Record<number, number>
  weightOffsets: Record<string, number>
  committedTasks: Record<string, number>
  lastCommitTime: number | null
  resolveVersion: number
  debugMode: boolean
  debugDateOverride: string | null
  debugTimeOverride: number | null
}

export interface DomainSlices {
  tasks: ZustandPersisted<TasksSliceState>
  blocks: ZustandPersisted<BlocksSliceState>
  routines: ZustandPersisted<RoutinesSliceState>
  anchors: ZustandPersisted<AnchorsSliceState>
  planner: ZustandPersisted<PlannerSliceState>
  obligations: ZustandPersisted<ObligationsSliceState>
  recovery: ZustandPersisted<RecoverySliceState>
  rot: ZustandPersisted<RotSliceState>
  scheduler: ZustandPersisted<SchedulerSliceState>
  menu: ZustandPersisted<MenuDataState>
}

export function extractDomainSlices(envelope: LoadedStateEnvelope): DomainSlices {
  const rawMenu = readZustandSlice<Partial<MenuDataState>>(
    envelope,
    STORE_KEYS.menu,
    createDefaultMenuDataState(),
    2
  )
  return {
    tasks: readZustandSlice<TasksSliceState>(envelope, STORE_KEYS.tasks, { tasks: [] }, 4),
    blocks: readZustandSlice<BlocksSliceState>(envelope, STORE_KEYS.blocks, { blocks: [] }, 2),
    routines: readZustandSlice<RoutinesSliceState>(
      envelope,
      STORE_KEYS.routines,
      { routines: [] },
      2
    ),
    anchors: readZustandSlice<AnchorsSliceState>(
      envelope,
      STORE_KEYS.anchors,
      { anchors: [], slots: [], templates: [] },
      2
    ),
    planner: readZustandSlice<PlannerSliceState>(
      envelope,
      STORE_KEYS.planner,
      { dayPlans: [], weekPlan: { days: {} }, calendarEvents: [], eventTemplates: [] },
      2
    ),
    obligations: readZustandSlice<ObligationsSliceState>(
      envelope,
      STORE_KEYS.obligations,
      { obligations: [], doneTasks: [] },
      3
    ),
    recovery: readZustandSlice<RecoverySliceState>(
      envelope,
      STORE_KEYS.recovery,
      { plans: [] },
      2
    ),
    rot: readZustandSlice<RotSliceState>(
      envelope,
      STORE_KEYS.rot,
      { entries: [] },
      2
    ),
    scheduler: readZustandSlice<SchedulerSliceState>(
      envelope,
      STORE_KEYS.scheduler,
      {
        schedule: null,
        confirmedAnchors: [],
        adhocTasks: [],
        skippedTaskIds: [],
        doneTasks: [],
        doneItems: [],
        postponedTasks: [],
        lastDoneAt: {},
        weightOffsets: {},
        committedTasks: {},
        lastCommitTime: null,
        resolveVersion: 0,
        debugMode: false,
        debugDateOverride: null,
        debugTimeOverride: null,
      },
      0
    ),
    menu: {
      state: normalizeMenuPersistedState(rawMenu.state),
      version: 2,
    },
  }
}

export function persistDomainSlices(envelope: LoadedStateEnvelope, slices: DomainSlices): void {
  writeZustandSlice(envelope, STORE_KEYS.tasks, slices.tasks)
  writeZustandSlice(envelope, STORE_KEYS.blocks, slices.blocks)
  writeZustandSlice(envelope, STORE_KEYS.routines, slices.routines)
  writeZustandSlice(envelope, STORE_KEYS.anchors, slices.anchors)
  writeZustandSlice(envelope, STORE_KEYS.planner, slices.planner)
  writeZustandSlice(envelope, STORE_KEYS.obligations, slices.obligations)
  writeZustandSlice(envelope, STORE_KEYS.recovery, slices.recovery)
  writeZustandSlice(envelope, STORE_KEYS.rot, slices.rot)
  writeZustandSlice(envelope, STORE_KEYS.scheduler, slices.scheduler)
  writeZustandSlice(envelope, STORE_KEYS.menu, slices.menu)
}

function getOrderedRoutineTaskViews(
  routine: Routine,
  slices: DomainSlices
): {
  taskId: string
  title: string
  blockId: string
  blockName: string
  anchorId: string
  anchorName: string
  isBackground: boolean
  relativeWeight: number
  durationMinutes: number
  config?: RoutineTaskConfig
}[] {
  const taskMap = new Map(slices.tasks.state.tasks.map((t) => [t.id, t]))
  const blockMap = new Map(slices.blocks.state.blocks.map((b) => [b.id, b]))
  const anchorMap = new Map(slices.anchors.state.anchors.map((a) => [a.id, a]))
  const configMap = new Map((routine.taskConfigs ?? []).map((tc) => [tc.taskId, tc]))

  const fetched: {
    taskId: string
    title: string
    blockId: string
    blockName: string
    anchorId: string
    anchorName: string
    isBackground: boolean
    relativeWeight: number
    durationMinutes: number
    config?: RoutineTaskConfig
  }[] = []
  const seen = new Set<string>()

  for (const bc of routine.blockConfigs) {
    const block = blockMap.get(bc.blockId)
    if (!block) continue
    const anchor = anchorMap.get(bc.anchorId)
    const sorted = [...block.entries].sort((a, b) => a.order - b.order)
    for (const entry of sorted) {
      if (seen.has(entry.taskId)) continue
      seen.add(entry.taskId)
      const task = taskMap.get(entry.taskId)
      const cfg = configMap.get(entry.taskId)
      fetched.push({
        taskId: entry.taskId,
        title: cfg?.titleOverride || task?.title || entry.taskId,
        blockId: block.id,
        blockName: block.name,
        anchorId: bc.anchorId,
        anchorName: anchor?.name ?? (bc.anchorId || 'Unassigned'),
        isBackground: entry.isBackground,
        relativeWeight: cfg?.relativeWeight ?? 0,
        durationMinutes: cfg?.durationMinutes ?? task?.durationMinutes ?? 30,
        config: cfg,
      })
    }
  }

  if (!routine.taskOrder || routine.taskOrder.length === 0) {
    return fetched
  }

  const orderIndex = new Map<string, number>()
  routine.taskOrder.forEach((id, idx) => orderIndex.set(id, idx))

  return [...fetched].sort((a, b) => {
    const ai = orderIndex.get(a.taskId)
    const bi = orderIndex.get(b.taskId)
    if (ai !== undefined && bi !== undefined) return ai - bi
    if (ai !== undefined) return -1
    if (bi !== undefined) return 1
    return 0
  })
}

function normalizeBlockEntries(entries: BlockEntry[]): BlockEntry[] {
  const seen = new Set<string>()
  const normalized: BlockEntry[] = []
  const sorted = [...entries].sort((a, b) => a.order - b.order)
  for (const e of sorted) {
    if (seen.has(e.taskId)) {
      throw new Error(`Duplicate taskId "${e.taskId}" in block entries`)
    }
    seen.add(e.taskId)
    normalized.push({
      taskId: e.taskId,
      order: normalized.length,
      isBackground: Boolean(e.isBackground),
      ...(e.requires && e.requires.length > 0 ? { requires: [...new Set(e.requires)] } : {}),
      ...(e.dropIfParentMissed ? { dropIfParentMissed: true } : {}),
      ...(e.dropParentIfMissed ? { dropParentIfMissed: true } : {}),
    })
  }
  return normalized
}

function pruneRoutineTaskOrders(slices: DomainSlices): void {
  const blockMap = new Map(slices.blocks.state.blocks.map((b) => [b.id, b]))
  slices.routines.state.routines = slices.routines.state.routines.map((r) => {
    if (!r.taskOrder || r.taskOrder.length === 0) return r
    const activeIds = new Set<string>()
    for (const bc of r.blockConfigs) {
      const blk = blockMap.get(bc.blockId)
      if (!blk) continue
      for (const entry of blk.entries) activeIds.add(entry.taskId)
    }
    const nextOrder = r.taskOrder.filter((id) => activeIds.has(id))
    if (nextOrder.length === r.taskOrder.length) return r
    const nextRoutine = { ...r }
    if (nextOrder.length > 0) nextRoutine.taskOrder = nextOrder
    else delete nextRoutine.taskOrder
    return nextRoutine
  })
}

function assertTasksExist(taskIds: string[], slices: DomainSlices): void {
  const validIds = new Set(slices.tasks.state.tasks.map((t) => t.id))
  for (const id of taskIds) {
    if (!validIds.has(id)) {
      throw new Error(`Task not found: "${id}"`)
    }
  }
}

function assertRoutineBlockConfigsValid(
  blockConfigs: RoutineBlockConfig[],
  slices: DomainSlices
): void {
  const blockIds = new Set(slices.blocks.state.blocks.map((b) => b.id))
  const anchorIds = new Set(slices.anchors.state.anchors.map((a) => a.id))
  const seenBlocks = new Set<string>()
  for (const bc of blockConfigs) {
    if (!blockIds.has(bc.blockId)) {
      throw new Error(`Block not found: "${bc.blockId}"`)
    }
    if (seenBlocks.has(bc.blockId)) {
      throw new Error(`Duplicate blockId "${bc.blockId}" in routine blockConfigs`)
    }
    seenBlocks.add(bc.blockId)
    if (bc.anchorId && !anchorIds.has(bc.anchorId)) {
      throw new Error(`Anchor not found: "${bc.anchorId}"`)
    }
  }
}

// --- Anchors & Slots (Read-Only Reference) ---

export function listAnchorsAndSlots(slices: DomainSlices) {
  return {
    anchors: slices.anchors.state.anchors,
    slots: slices.anchors.state.slots,
    templates: slices.anchors.state.templates,
  }
}

// --- Tasks ---

export function listTasks(slices: DomainSlices, input: { search?: string } = {}) {
  const q = input.search?.trim().toLowerCase()
  const filtered = q
    ? slices.tasks.state.tasks.filter((t) => t.title.toLowerCase().includes(q))
    : slices.tasks.state.tasks

  return filtered.map((task) => ({
    ...task,
    usedInBlocks: slices.blocks.state.blocks
      .filter((b) => b.entries.some((e) => e.taskId === task.id))
      .map((b) => ({ id: b.id, name: b.name })),
    customizedInRoutines: slices.routines.state.routines
      .filter((r) => r.taskConfigs?.some((tc) => tc.taskId === task.id))
      .map((r) => ({ id: r.id, name: r.name })),
  }))
}

export function getTask(slices: DomainSlices, input: { taskId: string }) {
  const task = slices.tasks.state.tasks.find((t) => t.id === input.taskId)
  if (!task) throw new Error(`Task not found: "${input.taskId}"`)
  return {
    ...task,
    usedInBlocks: slices.blocks.state.blocks
      .filter((b) => b.entries.some((e) => e.taskId === task.id))
      .map((b) => ({ id: b.id, name: b.name })),
    customizedInRoutines: slices.routines.state.routines
      .filter((r) => r.taskConfigs?.some((tc) => tc.taskId === task.id))
      .map((r) => ({ id: r.id, name: r.name })),
  }
}

export interface CreateTaskInput {
  title: string
  durationMinutes?: number
  weight?: number
  minDurationMinutes?: number
  parentId?: string
  links?: TaskLink[]
  weightCurve?: WeightPoint[]
  durationCurve?: WeightPoint[]
  expiresAt?: string
  fixedEndTime?: number
  alterEgos?: TaskAlterEgo[]
  knobs?: Partial<TaskKnobs>
}

export function createTask(
  slices: DomainSlices,
  input: CreateTaskInput
): { task: Task; commitMessage: string } {
  const title = input.title.trim()
  if (!title) throw new Error('Task title cannot be empty')
  if (input.parentId) {
    assertTasksExist([input.parentId], slices)
  }

  const links = input.links
  const weightCurve = input.weightCurve
  const durationCurve = input.durationCurve
  const expiresAt = input.expiresAt
  const fixedEndTime = input.fixedEndTime
  const alterEgos = input.alterEgos

  const knobs: TaskKnobs = {
    isMother: input.knobs?.isMother ?? Boolean(links && links.length > 0),
    hasWeightCurve: input.knobs?.hasWeightCurve ?? Boolean(weightCurve && weightCurve.length > 0),
    hasExpiry: input.knobs?.hasExpiry ?? Boolean(expiresAt),
    ...(input.knobs?.hasFixedEndTime ?? fixedEndTime !== undefined
      ? { hasFixedEndTime: true }
      : {}),
    ...(input.knobs?.hasAlterEgos ?? Boolean(alterEgos && alterEgos.length > 0)
      ? { hasAlterEgos: true }
      : {}),
    ...(input.knobs?.hasDurationCurve ?? Boolean(durationCurve && durationCurve.length > 0)
      ? { hasDurationCurve: true }
      : {}),
  }

  const task: Task = {
    id: crypto.randomUUID(),
    title,
    weight: input.weight ?? 100,
    durationMinutes: input.durationMinutes ?? 30,
    ...(input.minDurationMinutes !== undefined
      ? { minDurationMinutes: input.minDurationMinutes }
      : {}),
    ...(input.parentId ? { parentId: input.parentId } : {}),
    ...(links ? { links } : {}),
    ...(weightCurve ? { weightCurve } : {}),
    ...(durationCurve ? { durationCurve } : {}),
    ...(expiresAt ? { expiresAt } : {}),
    ...(fixedEndTime !== undefined ? { fixedEndTime } : {}),
    ...(alterEgos ? { alterEgos } : {}),
    knobs,
  }

  slices.tasks.state.tasks = [...slices.tasks.state.tasks, task]
  return { task, commitMessage: `create task "${task.title}"` }
}

export interface UpdateTaskInput {
  taskId: string
  title?: string
  durationMinutes?: number
  weight?: number
  minDurationMinutes?: number | null
  parentId?: string | null
  links?: TaskLink[] | null
  weightCurve?: WeightPoint[] | null
  durationCurve?: WeightPoint[] | null
  expiresAt?: string | null
  fixedEndTime?: number | null
  alterEgos?: TaskAlterEgo[] | null
  knobs?: Partial<TaskKnobs>
}

export function updateTask(
  slices: DomainSlices,
  input: UpdateTaskInput
): { task: Task; commitMessage: string } {
  const idx = slices.tasks.state.tasks.findIndex((t) => t.id === input.taskId)
  if (idx === -1) throw new Error(`Task not found: "${input.taskId}"`)

  const existing = slices.tasks.state.tasks[idx]
  const next: Task = {
    ...existing,
    knobs: { ...existing.knobs, ...(input.knobs ?? {}) },
  }

  if (input.title !== undefined) {
    const trimmed = input.title.trim()
    if (!trimmed) throw new Error('Task title cannot be empty')
    next.title = trimmed
  }
  if (input.durationMinutes !== undefined) next.durationMinutes = input.durationMinutes
  if (input.weight !== undefined) next.weight = input.weight
  if (input.minDurationMinutes === null) delete next.minDurationMinutes
  else if (input.minDurationMinutes !== undefined) next.minDurationMinutes = input.minDurationMinutes

  if (input.parentId === null) {
    delete next.parentId
  } else if (input.parentId !== undefined) {
    if (input.parentId === input.taskId) {
      throw new Error('Task cannot be its own parent')
    }
    assertTasksExist([input.parentId], slices)
    // Walk ancestors to prevent parentId cycles
    const seen = new Set<string>([input.taskId])
    let cursor: string | undefined = input.parentId
    while (cursor) {
      if (seen.has(cursor)) {
        throw new Error(`Circular parentId hierarchy detected involving "${input.taskId}"`)
      }
      seen.add(cursor)
      cursor = slices.tasks.state.tasks.find((t) => t.id === cursor)?.parentId
    }
    next.parentId = input.parentId
  }

  if (input.links === null) {
    delete next.links
    if (input.knobs?.isMother === undefined) next.knobs.isMother = false
  } else if (input.links !== undefined) {
    next.links = input.links
    if (input.knobs?.isMother === undefined) next.knobs.isMother = input.links.length > 0
  }

  if (input.weightCurve === null) {
    delete next.weightCurve
    if (input.knobs?.hasWeightCurve === undefined) next.knobs.hasWeightCurve = false
  } else if (input.weightCurve !== undefined) {
    next.weightCurve = input.weightCurve
    if (input.knobs?.hasWeightCurve === undefined) {
      next.knobs.hasWeightCurve = input.weightCurve.length > 0
    }
  }

  if (input.durationCurve === null) {
    delete next.durationCurve
    if (input.knobs?.hasDurationCurve === undefined) next.knobs.hasDurationCurve = false
  } else if (input.durationCurve !== undefined) {
    next.durationCurve = input.durationCurve
    if (input.knobs?.hasDurationCurve === undefined) {
      next.knobs.hasDurationCurve = input.durationCurve.length > 0
    }
  }

  if (input.expiresAt === null) {
    delete next.expiresAt
    if (input.knobs?.hasExpiry === undefined) next.knobs.hasExpiry = false
  } else if (input.expiresAt !== undefined) {
    next.expiresAt = input.expiresAt
    if (input.knobs?.hasExpiry === undefined) next.knobs.hasExpiry = Boolean(input.expiresAt)
  }

  if (input.fixedEndTime === null) {
    delete next.fixedEndTime
    if (input.knobs?.hasFixedEndTime === undefined) next.knobs.hasFixedEndTime = false
  } else if (input.fixedEndTime !== undefined) {
    next.fixedEndTime = input.fixedEndTime
    if (input.knobs?.hasFixedEndTime === undefined) next.knobs.hasFixedEndTime = true
  }

  if (input.alterEgos === null) {
    delete next.alterEgos
    if (input.knobs?.hasAlterEgos === undefined) next.knobs.hasAlterEgos = false
  } else if (input.alterEgos !== undefined) {
    next.alterEgos = input.alterEgos
    if (input.knobs?.hasAlterEgos === undefined) next.knobs.hasAlterEgos = input.alterEgos.length > 0
  }

  slices.tasks.state.tasks = slices.tasks.state.tasks.map((t, i) => (i === idx ? next : t))
  return { task: next, commitMessage: `update task "${next.title}"` }
}

export function deleteTask(
  slices: DomainSlices,
  input: { taskId: string; cascade?: boolean }
): { deletedTaskId: string; title: string; cleanedReferences: boolean; commitMessage: string } {
  const existing = slices.tasks.state.tasks.find((t) => t.id === input.taskId)
  if (!existing) throw new Error(`Task not found: "${input.taskId}"`)

  const cascade = input.cascade !== false
  slices.tasks.state.tasks = slices.tasks.state.tasks
    .filter((t) => t.id !== input.taskId)
    .map((t) => {
      if (!cascade) return t
      const nextLinks = t.links?.filter((l) => l.linkedTaskId !== input.taskId)
      const nextParentId = t.parentId === input.taskId ? undefined : t.parentId
      return {
        ...t,
        ...(t.links ? { links: nextLinks } : {}),
        ...(t.parentId !== undefined ? { parentId: nextParentId } : {}),
      }
    })

  if (cascade) {
    slices.blocks.state.blocks = slices.blocks.state.blocks.map((b) => ({
      ...b,
      entries: normalizeBlockEntries(
        b.entries
          .filter((e) => e.taskId !== input.taskId)
          .map((e) =>
            e.requires ? { ...e, requires: e.requires.filter((r) => r !== input.taskId) } : e
          )
      ),
    }))

    slices.routines.state.routines = slices.routines.state.routines.map((r) => {
      const nextConfigs = r.taskConfigs?.filter((tc) => tc.taskId !== input.taskId)
      const nextOrder = r.taskOrder?.filter((id) => id !== input.taskId)
      return {
        ...r,
        ...(r.taskConfigs
          ? { taskConfigs: nextConfigs && nextConfigs.length > 0 ? nextConfigs : undefined }
          : {}),
        ...(r.taskOrder
          ? { taskOrder: nextOrder && nextOrder.length > 0 ? nextOrder : undefined }
          : {}),
      }
    })

    slices.obligations.state.obligations = slices.obligations.state.obligations.map((ob) => ({
      ...ob,
      tasks: ob.tasks
        .filter((t) => t.taskId !== input.taskId)
        .map((t, idx) => ({
          ...t,
          order: idx,
          ...(t.dependsOn
            ? { dependsOn: t.dependsOn.filter((id) => id !== input.taskId) }
            : {}),
        })),
    }))

    slices.recovery.state.plans = slices.recovery.state.plans.map((p) => {
      const next: RecoveryPlan = {
        ...p,
        taskIds: p.taskIds.filter((id) => id !== input.taskId),
      }
      if (next.autoCondition?.taskId === input.taskId) {
        delete next.autoCondition
      }
      return next
    })

    slices.planner.state.calendarEvents = slices.planner.state.calendarEvents.map((e) => ({
      ...e,
      taskIds: e.taskIds.filter((id) => id !== input.taskId),
    }))

    slices.planner.state.eventTemplates = slices.planner.state.eventTemplates.map((t) => ({
      ...t,
      taskIds: t.taskIds.filter((id) => id !== input.taskId),
    }))

    slices.rot.state.entries = slices.rot.state.entries.map((entry) => ({
      ...entry,
      suspendedTaskIds: entry.suspendedTaskIds.filter((id) => id !== input.taskId),
    }))
  }

  return {
    deletedTaskId: input.taskId,
    title: existing.title,
    cleanedReferences: cascade,
    commitMessage: `delete task "${existing.title}"`,
  }
}

// --- Blocks ---

function enrichBlock(block: Block, slices: DomainSlices) {
  const taskMap = new Map(slices.tasks.state.tasks.map((t) => [t.id, t]))
  const sortedEntries = [...block.entries].sort((a, b) => a.order - b.order)
  return {
    ...block,
    entries: sortedEntries.map((entry) => ({
      ...entry,
      taskTitle: taskMap.get(entry.taskId)?.title ?? null,
    })),
    usedInRoutines: slices.routines.state.routines
      .filter((r) => r.blockConfigs.some((bc) => bc.blockId === block.id))
      .map((r) => ({ id: r.id, name: r.name })),
  }
}

export function listBlocks(slices: DomainSlices, input: { search?: string } = {}) {
  const q = input.search?.trim().toLowerCase()
  const filtered = q
    ? slices.blocks.state.blocks.filter((b) => b.name.toLowerCase().includes(q))
    : slices.blocks.state.blocks
  return filtered.map((b) => enrichBlock(b, slices))
}

export function getBlock(slices: DomainSlices, input: { blockId: string }) {
  const block = slices.blocks.state.blocks.find((b) => b.id === input.blockId)
  if (!block) throw new Error(`Block not found: "${input.blockId}"`)
  return enrichBlock(block, slices)
}

export interface BlockEntryInput {
  taskId: string
  order?: number
  isBackground?: boolean
  requires?: string[]
  dropIfParentMissed?: boolean
  dropParentIfMissed?: boolean
}

export function createBlock(
  slices: DomainSlices,
  input: { name: string; entries?: BlockEntryInput[] }
): { block: ReturnType<typeof enrichBlock>; commitMessage: string } {
  const name = input.name.trim()
  if (!name) throw new Error('Block name cannot be empty')

  const rawEntries: BlockEntry[] = (input.entries ?? []).map((e, idx) => ({
    taskId: e.taskId,
    order: e.order ?? idx,
    isBackground: Boolean(e.isBackground),
    ...(e.requires ? { requires: e.requires } : {}),
    ...(e.dropIfParentMissed ? { dropIfParentMissed: true } : {}),
    ...(e.dropParentIfMissed ? { dropParentIfMissed: true } : {}),
  }))

  assertTasksExist(
    rawEntries.map((e) => e.taskId),
    slices
  )
  const entries = normalizeBlockEntries(rawEntries)
  assertValidBlockDag(name, entries)

  const block: Block = {
    id: crypto.randomUUID(),
    name,
    entries,
  }
  slices.blocks.state.blocks = [...slices.blocks.state.blocks, block]
  return { block: enrichBlock(block, slices), commitMessage: `create block "${block.name}"` }
}

export function updateBlock(
  slices: DomainSlices,
  input: { blockId: string; name?: string; entries?: BlockEntryInput[] }
): { block: ReturnType<typeof enrichBlock>; commitMessage: string } {
  const idx = slices.blocks.state.blocks.findIndex((b) => b.id === input.blockId)
  if (idx === -1) throw new Error(`Block not found: "${input.blockId}"`)

  const existing = slices.blocks.state.blocks[idx]
  const nextName = input.name !== undefined ? input.name.trim() : existing.name
  if (!nextName) throw new Error('Block name cannot be empty')

  let nextEntries = existing.entries
  if (input.entries !== undefined) {
    const rawEntries: BlockEntry[] = input.entries.map((e, i) => ({
      taskId: e.taskId,
      order: e.order ?? i,
      isBackground: Boolean(e.isBackground),
      ...(e.requires ? { requires: e.requires } : {}),
      ...(e.dropIfParentMissed ? { dropIfParentMissed: true } : {}),
      ...(e.dropParentIfMissed ? { dropParentIfMissed: true } : {}),
    }))
    assertTasksExist(
      rawEntries.map((e) => e.taskId),
      slices
    )
    nextEntries = normalizeBlockEntries(rawEntries)
  }

  assertValidBlockDag(nextName, nextEntries)

  const updated: Block = { ...existing, name: nextName, entries: nextEntries }
  slices.blocks.state.blocks = slices.blocks.state.blocks.map((b, i) => (i === idx ? updated : b))
  pruneRoutineTaskOrders(slices)
  return { block: enrichBlock(updated, slices), commitMessage: `update block "${updated.name}"` }
}

export function upsertBlockEntry(
  slices: DomainSlices,
  input: {
    blockId: string
    taskId: string
    order?: number
    isBackground?: boolean
    requires?: string[]
    dropIfParentMissed?: boolean
    dropParentIfMissed?: boolean
  }
): { block: ReturnType<typeof enrichBlock>; commitMessage: string } {
  const idx = slices.blocks.state.blocks.findIndex((b) => b.id === input.blockId)
  if (idx === -1) throw new Error(`Block not found: "${input.blockId}"`)
  assertTasksExist([input.taskId], slices)

  const existing = slices.blocks.state.blocks[idx]
  const existingEntry = existing.entries.find((e) => e.taskId === input.taskId)

  const nextEntry: BlockEntry = {
    taskId: input.taskId,
    order: input.order ?? existingEntry?.order ?? existing.entries.length,
    isBackground: input.isBackground ?? existingEntry?.isBackground ?? false,
    ...(input.requires !== undefined
      ? input.requires.length > 0
        ? { requires: input.requires }
        : {}
      : existingEntry?.requires
        ? { requires: existingEntry.requires }
        : {}),
    ...(input.dropIfParentMissed ?? existingEntry?.dropIfParentMissed
      ? { dropIfParentMissed: true }
      : {}),
    ...(input.dropParentIfMissed ?? existingEntry?.dropParentIfMissed
      ? { dropParentIfMissed: true }
      : {}),
  }

  const rawEntries = existingEntry
    ? existing.entries.map((e) => (e.taskId === input.taskId ? nextEntry : e))
    : [...existing.entries, nextEntry]

  const entries = normalizeBlockEntries(rawEntries)
  assertValidBlockDag(existing.name, entries)

  const updated: Block = { ...existing, entries }
  slices.blocks.state.blocks = slices.blocks.state.blocks.map((b, i) => (i === idx ? updated : b))
  return {
    block: enrichBlock(updated, slices),
    commitMessage: `upsert entry in block "${updated.name}"`,
  }
}

export function removeBlockEntry(
  slices: DomainSlices,
  input: { blockId: string; taskId: string }
): { block: ReturnType<typeof enrichBlock>; commitMessage: string } {
  const idx = slices.blocks.state.blocks.findIndex((b) => b.id === input.blockId)
  if (idx === -1) throw new Error(`Block not found: "${input.blockId}"`)

  const existing = slices.blocks.state.blocks[idx]
  if (!existing.entries.some((e) => e.taskId === input.taskId)) {
    throw new Error(`Task "${input.taskId}" is not in block "${existing.name}"`)
  }

  const entries = normalizeBlockEntries(
    existing.entries
      .filter((e) => e.taskId !== input.taskId)
      .map((e) =>
        e.requires ? { ...e, requires: e.requires.filter((r) => r !== input.taskId) } : e
      )
  )

  const updated: Block = { ...existing, entries }
  slices.blocks.state.blocks = slices.blocks.state.blocks.map((b, i) => (i === idx ? updated : b))
  pruneRoutineTaskOrders(slices)
  return {
    block: enrichBlock(updated, slices),
    commitMessage: `remove entry from block "${updated.name}"`,
  }
}

export function deleteBlock(
  slices: DomainSlices,
  input: { blockId: string; cascade?: boolean }
): { deletedBlockId: string; name: string; cleanedReferences: boolean; commitMessage: string } {
  const existing = slices.blocks.state.blocks.find((b) => b.id === input.blockId)
  if (!existing) throw new Error(`Block not found: "${input.blockId}"`)

  const cascade = input.cascade !== false
  slices.blocks.state.blocks = slices.blocks.state.blocks.filter((b) => b.id !== input.blockId)

  if (cascade) {
    slices.routines.state.routines = slices.routines.state.routines.map((r) => ({
      ...r,
      blockConfigs: r.blockConfigs.filter((bc) => bc.blockId !== input.blockId),
    }))
    slices.obligations.state.obligations = slices.obligations.state.obligations.map((ob) => {
      if (!ob.blockIds) return ob
      const nextBlockIds = ob.blockIds.filter((id) => id !== input.blockId)
      const next = { ...ob }
      if (nextBlockIds.length > 0) next.blockIds = nextBlockIds
      else delete next.blockIds
      return next
    })
    slices.recovery.state.plans = slices.recovery.state.plans.map((p) => ({
      ...p,
      blockIds: p.blockIds.filter((id) => id !== input.blockId),
    }))
    pruneRoutineTaskOrders(slices)
  }

  return {
    deletedBlockId: input.blockId,
    name: existing.name,
    cleanedReferences: cascade,
    commitMessage: `delete block "${existing.name}"`,
  }
}

// --- Routines ---

function enrichRoutine(routine: Routine, slices: DomainSlices) {
  const blockMap = new Map(slices.blocks.state.blocks.map((b) => [b.id, b]))
  const anchorMap = new Map(slices.anchors.state.anchors.map((a) => [a.id, a]))
  return {
    ...routine,
    blockConfigs: routine.blockConfigs.map((bc) => ({
      ...bc,
      blockName: blockMap.get(bc.blockId)?.name ?? null,
      anchorName: anchorMap.get(bc.anchorId)?.name ?? null,
    })),
    orderedTasks: getOrderedRoutineTaskViews(routine, slices),
  }
}

export function listRoutines(
  slices: DomainSlices,
  input: { enabledOnly?: boolean; search?: string } = {}
) {
  const q = input.search?.trim().toLowerCase()
  const filtered = slices.routines.state.routines.filter((r) => {
    if (input.enabledOnly && !r.enabled) return false
    if (q && !r.name.toLowerCase().includes(q)) return false
    return true
  })
  return filtered.map((r) => enrichRoutine(r, slices))
}

export function getRoutine(slices: DomainSlices, input: { routineId: string }) {
  const routine = slices.routines.state.routines.find((r) => r.id === input.routineId)
  if (!routine) throw new Error(`Routine not found: "${input.routineId}"`)
  return enrichRoutine(routine, slices)
}

export interface CreateRoutineInput {
  name: string
  baseWeight?: number
  blockConfigs?: RoutineBlockConfig[]
  taskConfigs?: RoutineTaskConfig[]
  taskOrder?: string[]
  sequencerId?: string
  enabled?: boolean
}

export function createRoutine(
  slices: DomainSlices,
  input: CreateRoutineInput
): { routine: ReturnType<typeof enrichRoutine>; commitMessage: string } {
  const name = input.name.trim()
  if (!name) throw new Error('Routine name cannot be empty')

  const blockConfigs = input.blockConfigs ?? []
  assertRoutineBlockConfigsValid(blockConfigs, slices)

  if (input.taskConfigs) {
    assertTasksExist(
      input.taskConfigs.map((tc) => tc.taskId),
      slices
    )
  }
  if (input.taskOrder) {
    assertTasksExist(input.taskOrder, slices)
  }

  const routine: Routine = {
    id: crypto.randomUUID(),
    name,
    ...(input.baseWeight !== undefined ? { baseWeight: input.baseWeight } : {}),
    blockConfigs,
    ...(input.taskConfigs && input.taskConfigs.length > 0
      ? { taskConfigs: input.taskConfigs }
      : {}),
    ...(input.taskOrder && input.taskOrder.length > 0 ? { taskOrder: input.taskOrder } : {}),
    ...(input.sequencerId?.trim() ? { sequencerId: input.sequencerId.trim() } : {}),
    enabled: input.enabled ?? true,
  }

  slices.routines.state.routines = [...slices.routines.state.routines, routine]
  return {
    routine: enrichRoutine(routine, slices),
    commitMessage: `create routine "${routine.name}"`,
  }
}

export interface UpdateRoutineInput {
  routineId: string
  name?: string
  baseWeight?: number | null
  blockConfigs?: RoutineBlockConfig[]
  taskConfigs?: RoutineTaskConfig[] | null
  taskOrder?: string[] | null
  sequencerId?: string | null
  enabled?: boolean
}

export function updateRoutine(
  slices: DomainSlices,
  input: UpdateRoutineInput
): { routine: ReturnType<typeof enrichRoutine>; commitMessage: string } {
  const idx = slices.routines.state.routines.findIndex((r) => r.id === input.routineId)
  if (idx === -1) throw new Error(`Routine not found: "${input.routineId}"`)

  const existing = slices.routines.state.routines[idx]
  const next: Routine = { ...existing }

  if (input.name !== undefined) {
    const trimmed = input.name.trim()
    if (!trimmed) throw new Error('Routine name cannot be empty')
    next.name = trimmed
  }
  if (input.baseWeight === null) delete next.baseWeight
  else if (input.baseWeight !== undefined) next.baseWeight = input.baseWeight

  if (input.blockConfigs !== undefined) {
    assertRoutineBlockConfigsValid(input.blockConfigs, slices)
    next.blockConfigs = input.blockConfigs
  }

  if (input.taskConfigs === null) {
    delete next.taskConfigs
  } else if (input.taskConfigs !== undefined) {
    assertTasksExist(
      input.taskConfigs.map((tc) => tc.taskId),
      slices
    )
    if (input.taskConfigs.length > 0) next.taskConfigs = input.taskConfigs
    else delete next.taskConfigs
  }

  if (input.taskOrder === null) {
    delete next.taskOrder
  } else if (input.taskOrder !== undefined) {
    assertTasksExist(input.taskOrder, slices)
    if (input.taskOrder.length > 0) next.taskOrder = input.taskOrder
    else delete next.taskOrder
  }

  if (input.sequencerId === null || input.sequencerId === '') delete next.sequencerId
  else if (input.sequencerId !== undefined) next.sequencerId = input.sequencerId.trim()

  if (input.enabled !== undefined) next.enabled = input.enabled

  slices.routines.state.routines = slices.routines.state.routines.map((r, i) =>
    i === idx ? next : r
  )
  pruneRoutineTaskOrders(slices)
  return {
    routine: enrichRoutine(slices.routines.state.routines[idx], slices),
    commitMessage: `update routine "${next.name}"`,
  }
}

export function deleteRoutine(
  slices: DomainSlices,
  input: { routineId: string; cascade?: boolean }
): {
  deletedRoutineId: string
  name: string
  cleanedReferences: boolean
  commitMessage: string
} {
  const existing = slices.routines.state.routines.find((r) => r.id === input.routineId)
  if (!existing) throw new Error(`Routine not found: "${input.routineId}"`)

  const cascade = input.cascade !== false
  slices.routines.state.routines = slices.routines.state.routines.filter(
    (r) => r.id !== input.routineId
  )

  if (cascade) {
    slices.planner.state.dayPlans = slices.planner.state.dayPlans.map((dp) => ({
      ...dp,
      routineIds: dp.routineIds.filter((id) => id !== input.routineId),
    }))
  }

  return {
    deletedRoutineId: input.routineId,
    name: existing.name,
    cleanedReferences: cascade,
    commitMessage: `delete routine "${existing.name}"`,
  }
}

export interface SetRoutineTaskConfigInput {
  routineId: string
  taskId: string
  reset?: boolean
  titleOverride?: string | null
  durationMinutes?: number | null
  minDurationMinutes?: number | null
  relativeWeight?: number | null
  slotWeights?: Record<string, SlotWeightPoint[]> | null
  fallbackWeight?: number | null
  expiresAfterMinutes?: number | null
  idealTime?: number | null
  idealEndTime?: number | null
  selectedAlterEgoId?: string | null
}

export function setRoutineTaskConfig(
  slices: DomainSlices,
  input: SetRoutineTaskConfigInput
): { routine: ReturnType<typeof enrichRoutine>; commitMessage: string } {
  const idx = slices.routines.state.routines.findIndex((r) => r.id === input.routineId)
  if (idx === -1) throw new Error(`Routine not found: "${input.routineId}"`)
  assertTasksExist([input.taskId], slices)

  const existing = slices.routines.state.routines[idx]
  const currentConfigs = [...(existing.taskConfigs ?? [])]

  if (input.reset) {
    const filtered = currentConfigs.filter((tc) => tc.taskId !== input.taskId)
    const updated: Routine = {
      ...existing,
      ...(filtered.length > 0 ? { taskConfigs: filtered } : { taskConfigs: undefined }),
    }
    if (!updated.taskConfigs) delete updated.taskConfigs
    slices.routines.state.routines = slices.routines.state.routines.map((r, i) =>
      i === idx ? updated : r
    )
    return {
      routine: enrichRoutine(updated, slices),
      commitMessage: `reset task config in routine "${updated.name}"`,
    }
  }

  const prevTc = currentConfigs.find((tc) => tc.taskId === input.taskId) ?? {
    taskId: input.taskId,
  }
  const nextTc: RoutineTaskConfig = { ...prevTc }

  const applyNullable = <K extends keyof RoutineTaskConfig>(
    key: K,
    val: RoutineTaskConfig[K] | null | undefined
  ) => {
    if (val === null) delete nextTc[key]
    else if (val !== undefined) nextTc[key] = val
  }

  applyNullable('titleOverride', input.titleOverride)
  applyNullable('durationMinutes', input.durationMinutes)
  applyNullable('minDurationMinutes', input.minDurationMinutes)
  applyNullable('relativeWeight', input.relativeWeight)
  applyNullable('slotWeights', input.slotWeights)
  applyNullable('fallbackWeight', input.fallbackWeight)
  applyNullable('expiresAfterMinutes', input.expiresAfterMinutes)
  applyNullable('idealTime', input.idealTime)
  applyNullable('idealEndTime', input.idealEndTime)
  applyNullable('selectedAlterEgoId', input.selectedAlterEgoId)

  const hasExisting = currentConfigs.some((tc) => tc.taskId === input.taskId)
  const nextConfigs = hasExisting
    ? currentConfigs.map((tc) => (tc.taskId === input.taskId ? nextTc : tc))
    : [...currentConfigs, nextTc]

  const updated: Routine = { ...existing, taskConfigs: nextConfigs }
  slices.routines.state.routines = slices.routines.state.routines.map((r, i) =>
    i === idx ? updated : r
  )
  return {
    routine: enrichRoutine(updated, slices),
    commitMessage: `update task config in routine "${updated.name}"`,
  }
}

export function reorderRoutineTasks(
  slices: DomainSlices,
  input: {
    routineId: string
    taskOrder: string[]
    applyRelativeWeights?: boolean
    weightStep?: number
  }
): { routine: ReturnType<typeof enrichRoutine>; commitMessage: string } {
  const idx = slices.routines.state.routines.findIndex((r) => r.id === input.routineId)
  if (idx === -1) throw new Error(`Routine not found: "${input.routineId}"`)

  const existing = slices.routines.state.routines[idx]
  const currentOrdered = getOrderedRoutineTaskViews(existing, slices).map((t) => t.taskId)
  const validSet = new Set(currentOrdered)

  // Validate no unknown/duplicate IDs, and append any omitted routine tasks in existing order
  const seen = new Set<string>()
  const mergedOrder: string[] = []
  for (const id of input.taskOrder) {
    if (!validSet.has(id)) {
      throw new Error(`Task "${id}" does not belong to any block attached to routine "${existing.name}"`)
    }
    if (seen.has(id)) {
      throw new Error(`Duplicate taskId "${id}" in taskOrder`)
    }
    seen.add(id)
    mergedOrder.push(id)
  }
  for (const id of currentOrdered) {
    if (!seen.has(id)) mergedOrder.push(id)
  }

  let nextConfigs = existing.taskConfigs ? [...existing.taskConfigs] : []
  if (input.applyRelativeWeights !== false && mergedOrder.length > 0) {
    const step = input.weightStep ?? 5
    const byId = new Map(nextConfigs.map((tc) => [tc.taskId, tc]))
    const total = mergedOrder.length
    mergedOrder.forEach((taskId, orderIdx) => {
      const relativeWeight = (total - 1 - orderIdx) * step
      const prev = byId.get(taskId)
      if (prev) {
        nextConfigs = nextConfigs.map((tc) =>
          tc.taskId === taskId ? { ...tc, relativeWeight } : tc
        )
      } else {
        nextConfigs.push({ taskId, relativeWeight })
      }
    })
  }

  const updated: Routine = {
    ...existing,
    taskOrder: mergedOrder,
    ...(nextConfigs.length > 0 ? { taskConfigs: nextConfigs } : {}),
  }
  slices.routines.state.routines = slices.routines.state.routines.map((r, i) =>
    i === idx ? updated : r
  )
  return {
    routine: enrichRoutine(updated, slices),
    commitMessage: `reorder tasks in routine "${updated.name}"`,
  }
}
