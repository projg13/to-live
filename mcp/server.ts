import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import {
  type StateBackendConfig,
  loadStateEnvelope,
  saveStateEnvelope,
  withStateWriteLock,
} from './stateStore.ts'
import {
  type DomainSlices,
  createBlock,
  createRoutine,
  createTask,
  deleteBlock,
  deleteRoutine,
  deleteTask,
  extractDomainSlices,
  getBlock,
  getRoutine,
  getTask,
  listAnchorsAndSlots,
  listBlocks,
  listRoutines,
  listTasks,
  persistDomainSlices,
  removeBlockEntry,
  reorderRoutineTasks,
  setRoutineTaskConfig,
  updateBlock,
  updateRoutine,
  updateTask,
  upsertBlockEntry,
} from './operations.ts'
import {
  addAdhocTask,
  commitTask,
  confirmAnchor,
  createAdhocFromTask,
  getSchedule,
  goToPin,
  listScheduleOverview,
  markTaskDone,
  parseTimeToMinutes,
  recalculateSchedule,
  removeAdhocTask,
  resetSchedule,
  setDebugDateOverride,
  setWeightOffset,
  skipOrUnskipTask,
  triggerOrResolveRecovery,
  uncommitTask,
  unconfirmAnchor,
  unmarkTaskDone,
  updateAdhocTask,
} from './scheduleOps.ts'
import {
  clearObligationDone,
  clearRecoveryDone,
  createEvent,
  createObligation,
  createRecoveryPlan,
  deleteEvent,
  deleteObligation,
  deleteRecoveryPlan,
  listEvents,
  listObligations,
  listRecoveryPlans,
  listRotEntries,
  manageAnchor,
  manageAnchorTemplate,
  manageDayPlan,
  manageEventTemplate,
  manageRotEntry,
  manageSlot,
  setWeekPlan,
  updateEvent,
  updateObligation,
  updateRecoveryPlan,
} from './plannerOps.ts'
import type { IngredientScalingRule } from '../src/types/menu.ts'
import {
  deleteIngredient,
  deleteRecipe,
  getKitchenOverview,
  getMenuPlan,
  listEatingSlots,
  listIngredients,
  listRecipes,
  manageDayMenuTemplates,
  manageEatingSlots,
  managePrePrep,
  manageShoppingList,
  markMealCooked,
  setMealSlot,
  updatePantryStock,
  upsertIngredient,
  upsertRecipe,
} from './kitchenOps.ts'
import {
  createRule,
  deleteRule,
  listRules,
  logRuleMistake,
  manageRuleCategory,
  organizeRules,
  toggleRuleInternalized,
  updateRule,
} from './rulesOps.ts'

const weightPointSchema = z.object({
  time: z.number().min(0).max(1439).describe('Minutes from midnight (0-1439)'),
  value: z.number().describe('Weight or duration value at this time point'),
})

const taskLinkSchema = z.object({
  linkedTaskId: z.string().min(1),
  continuity: z.enum(['resumable', 'breakable']).optional(),
})

const taskAlterEgoSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  titleOverride: z.string().optional(),
  durationMinutes: z.number().positive(),
  triggerDelayMinutes: z.number().nonnegative().optional(),
})

const taskKnobsSchema = z.object({
  isMother: z.boolean().optional(),
  hasWeightCurve: z.boolean().optional(),
  hasExpiry: z.boolean().optional(),
  hasFixedEndTime: z.boolean().optional(),
  hasAlterEgos: z.boolean().optional(),
  hasDurationCurve: z.boolean().optional(),
})

const blockEntrySchema = z.object({
  taskId: z.string().min(1),
  order: z.number().int().nonnegative().optional(),
  isBackground: z.boolean().optional(),
  requires: z.array(z.string().min(1)).optional(),
  dropIfParentMissed: z.boolean().optional(),
  dropParentIfMissed: z.boolean().optional(),
})

const routineBlockConfigSchema = z.object({
  blockId: z.string().min(1),
  anchorId: z.string(),
})

const slotWeightPointSchema = z.object({
  offsetMinutes: z.number(),
  value: z.number(),
})

const obligationTaskSchema = z.object({
  taskId: z.string().min(1),
  order: z.number().int().nonnegative(),
  dependsOn: z.array(z.string().min(1)).optional(),
})

const weightBracketSchema = z.object({
  maxDaysRemaining: z.number().nonnegative(),
  timeCurve: z.array(weightPointSchema),
})

const autoTriggerConditionSchema = z.object({
  taskId: z.string().min(1),
  consecutiveMisses: z.number().int().positive(),
})

const obligationRecurrenceSchema = z.enum([
  'one-time',
  'yearly',
  'quarterly',
  'custom',
  'monthly',
])

const monthlyRecurrenceTypeSchema = z.enum(['specific-day', 'relative'])
const weekOfMonthSchema = z.enum(['first', 'second', 'third', 'fourth', 'last'])
const dayOfWeekSelectionSchema = z.enum([
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
  'weekday',
  'weekend-day',
])

const routineTaskConfigSchema = z.object({
  taskId: z.string().min(1),
  titleOverride: z.string().optional(),
  durationMinutes: z.number().positive().optional(),
  minDurationMinutes: z.number().positive().optional(),
  relativeWeight: z.number().optional(),
  slotWeights: z.record(z.string(), z.array(slotWeightPointSchema)).optional(),
  fallbackWeight: z.number().optional(),
  expiresAfterMinutes: z.number().nonnegative().optional(),
  idealTime: z.number().min(0).max(1439).optional(),
  idealEndTime: z.number().min(0).max(2880).optional(),
  selectedAlterEgoId: z.string().optional(),
})

const scalingRuleSchema = z.object({
  mode: z.enum(['linear', 'power', 'fixed', 'table']),
  exponent: z.number().positive().max(2).optional().describe('Power exponent (default 0.65)'),
  table: z
    .record(z.string(), z.number().nonnegative())
    .optional()
    .describe('Explicit peopleCount -> scale multiplier map'),
})

function toScalingRule(
  rule: z.infer<typeof scalingRuleSchema> | null | undefined
): IngredientScalingRule | null | undefined {
  if (rule === null || rule === undefined) return rule
  return {
    mode: rule.mode,
    ...(rule.exponent !== undefined ? { exponent: rule.exponent } : {}),
    ...(rule.table
      ? {
          table: Object.fromEntries(
            Object.entries(rule.table).map(([k, v]) => [Number(k), v])
          ),
        }
      : {}),
  }
}

function formatSuccess(payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
  }
}

function formatError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err)
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
  }
}

export function createToLiveMcpServer(backendConfig?: StateBackendConfig): McpServer {
  const server = new McpServer(
    {
      name: 'to-live-mcp',
      version: '1.0.0',
    },
    {
      instructions:
        'You are connected to the shared to_live Cloud Run backend. Any write tool call immediately persists to the central cloud state (bumping version). Connected to_live dashboards sync on load/focus or when the user clicks Fetch/Sync on the dashboard.',
    }
  )

  const runRead = async <T>(fn: (slices: DomainSlices) => T) => {
    try {
      const envelope = await loadStateEnvelope(backendConfig)
      const slices = extractDomainSlices(envelope)
      const result = fn(slices)
      return formatSuccess({ source: envelope.sourceLabel, version: envelope.version, data: result })
    } catch (err) {
      return formatError(err)
    }
  }

  const runWrite = <T extends { commitMessage: string }>(fn: (slices: DomainSlices) => T) => {
    return withStateWriteLock(async () => {
      try {
        const envelope = await loadStateEnvelope(backendConfig)
        const slices = extractDomainSlices(envelope)
        const result = fn(slices)
        persistDomainSlices(envelope, slices)
        const { savedTo, version, updatedAt } = await saveStateEnvelope(
          envelope,
          result.commitMessage,
          backendConfig
        )
        return formatSuccess({
          savedTo,
          version,
          updatedAt,
          syncedToCloud: true,
          syncNote: 'Saved to shared cloud state; available immediately via dashboard Sync/Fetch.',
          ...result,
        })
      } catch (err) {
        return formatError(err)
      }
    })
  }

  // --- Reference (Anchors & Slots) ---
  server.registerTool(
    'list_anchors_and_slots',
    {
      title: 'List Anchors & Slots',
      description:
        'List anchors, slots, and anchor templates with resolved anchorName, slotName, spikeTimeFormatted, slot endTimeFormatted, and slot durationMinutes so you can map routine timings accurately.',
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () => runRead((slices) => listAnchorsAndSlots(slices))
  )

  // --- Tasks ---
  server.registerTool(
    'list_tasks',
    {
      title: 'List Tasks',
      description: 'List task templates, optionally filtered by title substring.',
      inputSchema: {
        search: z.string().optional().describe('Case-insensitive substring filter on task title'),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => runRead((slices) => listTasks(slices, args))
  )

  server.registerTool(
    'get_task',
    {
      title: 'Get Task',
      description: 'Get full details of a single task template by ID.',
      inputSchema: {
        taskId: z.string().min(1),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => runRead((slices) => getTask(slices, args))
  )

  server.registerTool(
    'create_task',
    {
      title: 'Create Task',
      description: 'Create a new task template.',
      inputSchema: {
        title: z.string().min(1),
        durationMinutes: z.number().positive().optional(),
        weight: z.number().optional(),
        minDurationMinutes: z.number().positive().optional(),
        parentId: z.string().min(1).optional(),
        links: z.array(taskLinkSchema).optional(),
        weightCurve: z.array(weightPointSchema).optional(),
        durationCurve: z.array(weightPointSchema).optional(),
        expiresAt: z.string().optional(),
        fixedEndTime: z.number().min(0).max(2880).optional(),
        alterEgos: z.array(taskAlterEgoSchema).optional(),
        knobs: taskKnobsSchema.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => createTask(slices, args))
  )

  server.registerTool(
    'update_task',
    {
      title: 'Update Task',
      description:
        'Update fields on an existing task template. Pass null to clear optional fields.',
      inputSchema: {
        taskId: z.string().min(1),
        title: z.string().min(1).optional(),
        durationMinutes: z.number().positive().optional(),
        weight: z.number().optional(),
        minDurationMinutes: z.number().positive().nullable().optional(),
        parentId: z.string().min(1).nullable().optional(),
        links: z.array(taskLinkSchema).nullable().optional(),
        weightCurve: z.array(weightPointSchema).nullable().optional(),
        durationCurve: z.array(weightPointSchema).nullable().optional(),
        expiresAt: z.string().nullable().optional(),
        fixedEndTime: z.number().min(0).max(2880).nullable().optional(),
        alterEgos: z.array(taskAlterEgoSchema).nullable().optional(),
        knobs: taskKnobsSchema.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => updateTask(slices, args))
  )

  server.registerTool(
    'delete_task',
    {
      title: 'Delete Task',
      description:
        'Delete a task template and (by default) clean dangling references in blocks and routines.',
      inputSchema: {
        taskId: z.string().min(1),
        cascade: z
          .boolean()
          .optional()
          .describe('Remove references from blocks, links, and routines (default: true)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args) => runWrite((slices) => deleteTask(slices, args))
  )

  // --- Blocks ---
  server.registerTool(
    'list_blocks',
    {
      title: 'List Blocks',
      description: 'List reusable task blocks with resolved task titles and routine usages.',
      inputSchema: {
        search: z.string().optional().describe('Case-insensitive substring filter on block name'),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => runRead((slices) => listBlocks(slices, args))
  )

  server.registerTool(
    'get_block',
    {
      title: 'Get Block',
      description: 'Get details of a block by ID, including ordered entries and DAG edges.',
      inputSchema: {
        blockId: z.string().min(1),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => runRead((slices) => getBlock(slices, args))
  )

  server.registerTool(
    'create_block',
    {
      title: 'Create Block',
      description: 'Create a new task block and validate its DAG dependencies.',
      inputSchema: {
        name: z.string().min(1),
        entries: z.array(blockEntrySchema).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => createBlock(slices, args))
  )

  server.registerTool(
    'update_block',
    {
      title: 'Update Block',
      description: 'Update a block name and/or replace its entries (validates task IDs & DAG).',
      inputSchema: {
        blockId: z.string().min(1),
        name: z.string().min(1).optional(),
        entries: z.array(blockEntrySchema).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => updateBlock(slices, args))
  )

  server.registerTool(
    'upsert_block_entry',
    {
      title: 'Upsert Block Entry',
      description: 'Add or update a single task entry inside an existing block (validates DAG).',
      inputSchema: {
        blockId: z.string().min(1),
        taskId: z.string().min(1),
        order: z.number().int().nonnegative().optional(),
        isBackground: z.boolean().optional(),
        requires: z.array(z.string().min(1)).optional(),
        dropIfParentMissed: z.boolean().optional(),
        dropParentIfMissed: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => upsertBlockEntry(slices, args))
  )

  server.registerTool(
    'remove_block_entry',
    {
      title: 'Remove Block Entry',
      description: 'Remove a task entry from a block and clean any DAG requires pointing to it.',
      inputSchema: {
        blockId: z.string().min(1),
        taskId: z.string().min(1),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args) => runWrite((slices) => removeBlockEntry(slices, args))
  )

  server.registerTool(
    'delete_block',
    {
      title: 'Delete Block',
      description: 'Delete a block and (by default) remove it from any routines.',
      inputSchema: {
        blockId: z.string().min(1),
        cascade: z
          .boolean()
          .optional()
          .describe('Remove blockConfigs references from routines (default: true)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args) => runWrite((slices) => deleteBlock(slices, args))
  )

  // --- Routines ---
  server.registerTool(
    'list_routines',
    {
      title: 'List Routines',
      description:
        'List routines with usedInDayPlans (weekday/template mappings), blockConfigs[].anchorSchedules (anchor start/end/slot window times), and orderedTasks enriched with slotTimings, idealTimeFormatted, idealEndTimeFormatted, expiryByTemplate, and slotWeightsResolved.',
      inputSchema: {
        enabledOnly: z.boolean().optional(),
        search: z.string().optional().describe('Case-insensitive substring filter on routine name'),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => runRead((slices) => listRoutines(slices, args))
  )

  server.registerTool(
    'get_routine',
    {
      title: 'Get Routine',
      description:
        'Get full details of a routine by ID, including usedInDayPlans, anchorSchedules (slot start/end/duration per template), effective weights, formatted start/end/expiry times, and resolved slotWeights curve windows.',
      inputSchema: {
        routineId: z.string().min(1),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => runRead((slices) => getRoutine(slices, args))
  )

  server.registerTool(
    'create_routine',
    {
      title: 'Create Routine',
      description: 'Create a new routine mapping blocks to anchors with optional task overrides.',
      inputSchema: {
        name: z.string().min(1),
        baseWeight: z.number().nonnegative().optional(),
        blockConfigs: z.array(routineBlockConfigSchema).optional(),
        taskConfigs: z.array(routineTaskConfigSchema).optional(),
        taskOrder: z.array(z.string().min(1)).optional(),
        sequencerId: z.string().optional(),
        enabled: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => createRoutine(slices, args))
  )

  server.registerTool(
    'update_routine',
    {
      title: 'Update Routine',
      description: 'Update routine metadata, blockConfigs, taskConfigs, taskOrder, or enabled state.',
      inputSchema: {
        routineId: z.string().min(1),
        name: z.string().min(1).optional(),
        baseWeight: z.number().nonnegative().nullable().optional(),
        blockConfigs: z.array(routineBlockConfigSchema).optional(),
        taskConfigs: z.array(routineTaskConfigSchema).nullable().optional(),
        taskOrder: z.array(z.string().min(1)).nullable().optional(),
        sequencerId: z.string().nullable().optional(),
        enabled: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => updateRoutine(slices, args))
  )

  server.registerTool(
    'set_routine_task_config',
    {
      title: 'Set Routine Task Config',
      description:
        'Update or reset per-task overrides inside a routine. idealTime/idealEndTime accept "HH:MM", "H:MM AM/PM", or minutes. slotWeights offsets are relative to the slot anchor start time (spikeTime): 1 point = flat slab from offset onward; 2+ points = piecewise linear window strictly 0 outside [first, last]. relativeWeight adds onto positive curve/fallback values. Use slotWeightPatch to update/remove a single slot curve without replacing other slots.',
      inputSchema: {
        routineId: z.string().min(1),
        taskId: z.string().min(1),
        reset: z.boolean().optional().describe('Set true to clear all overrides for this task'),
        titleOverride: z.string().nullable().optional(),
        durationMinutes: z.number().positive().nullable().optional(),
        minDurationMinutes: z.number().positive().nullable().optional(),
        relativeWeight: z.number().nullable().optional(),
        slotWeights: z
          .record(z.string(), z.array(slotWeightPointSchema))
          .nullable()
          .optional()
          .describe('Replace full slotId -> [{ offsetMinutes, value }] map (null clears all)'),
        slotWeightPatch: z
          .object({
            slotId: z.string().min(1).optional(),
            slotName: z.string().min(1).optional(),
            points: z
              .array(slotWeightPointSchema)
              .nullable()
              .describe('Points relative to slot anchor start, or null/[] to remove this slot curve'),
          })
          .optional()
          .describe('Update or remove a single slot curve by slotId or slotName'),
        fallbackWeight: z.number().nullable().optional(),
        expiresAfterMinutes: z.number().nonnegative().nullable().optional(),
        idealTime: z
          .union([z.string().min(1), z.number().min(0).max(1439)])
          .nullable()
          .optional()
          .describe('Ideal start time ("07:30", "7:30 AM", or 0..1439 minutes), or null to clear'),
        idealEndTime: z
          .union([z.string().min(1), z.number().min(0).max(2880)])
          .nullable()
          .optional()
          .describe('Hard ideal end boundary ("09:00", "9:00 AM", or 0..2880 minutes), or null to clear'),
        selectedAlterEgoId: z.string().nullable().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) =>
      runWrite((slices) =>
        setRoutineTaskConfig(slices, {
          ...args,
          idealTime:
            args.idealTime === null || args.idealTime === undefined
              ? args.idealTime
              : parseTimeToMinutes(args.idealTime, 1439),
          idealEndTime:
            args.idealEndTime === null || args.idealEndTime === undefined
              ? args.idealEndTime
              : parseTimeToMinutes(args.idealEndTime, 2880),
        })
      )
  )

  server.registerTool(
    'reorder_routine_tasks',
    {
      title: 'Reorder Routine Tasks',
      description:
        'Set custom taskOrder across all tasks fetched by a routine and (by default) assign descending relativeWeight values matching that order.',
      inputSchema: {
        routineId: z.string().min(1),
        taskOrder: z.array(z.string().min(1)).describe('Ordered taskIds for this routine'),
        applyRelativeWeights: z
          .boolean()
          .optional()
          .describe('Assign descending relativeWeight values based on taskOrder (default: true)'),
        weightStep: z
          .number()
          .positive()
          .optional()
          .describe('Weight step between consecutive tasks (default: 5)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => reorderRoutineTasks(slices, args))
  )

  server.registerTool(
    'delete_routine',
    {
      title: 'Delete Routine',
      description: 'Delete a routine and (by default) remove it from day plans.',
      inputSchema: {
        routineId: z.string().min(1),
        cascade: z
          .boolean()
          .optional()
          .describe('Remove routineId from dayPlans (default: true)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args) => runWrite((slices) => deleteRoutine(slices, args))
  )

  // --- Schedule & Daily Execution ---
  const timeInputSchema = z.union([
    z.string().min(1).describe('Time like "09:30" or "9:30 AM"'),
    z.number().min(0).max(1439).describe('Minutes from midnight (0-1439)'),
  ])

  server.registerTool(
    'get_schedule',
    {
      title: 'Get Schedule',
      description:
        'Compute the resolved daily schedule timeline (tasks, anchors, overflow, and diagnostics) for today or upcoming days.',
      inputSchema: {
        dayOffset: z
          .number()
          .int()
          .min(0)
          .max(6)
          .optional()
          .describe('0 = today (default), 1 = tomorrow, etc.'),
        daysCount: z
          .number()
          .int()
          .min(1)
          .max(7)
          .optional()
          .describe('Number of consecutive days to resolve (default: 1)'),
        date: z.string().optional().describe('Optional base ISO date (YYYY-MM-DD)'),
        timeMinutes: timeInputSchema.optional().describe('Optional current time override'),
        timezone: z.string().optional().describe('Optional IANA timezone (e.g. Asia/Kolkata)'),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => runRead((slices) => getSchedule(slices, args))
  )

  server.registerTool(
    'list_schedule_overview',
    {
      title: 'List Schedule Overview',
      description:
        'List day plans, week plan, calendar events, event templates, obligations, recovery plans, rot entries, ad-hoc tasks, anchor confirmations, weight offsets, and debug overrides.',
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () => runRead((slices) => listScheduleOverview(slices))
  )

  server.registerTool(
    'add_adhoc_task',
    {
      title: 'Add Ad-hoc Task',
      description: 'Add a one-off ad-hoc task to today or an upcoming day.',
      inputSchema: {
        title: z.string().min(1),
        startTime: timeInputSchema,
        durationMinutes: z.number().positive().optional(),
        weight: z.number().optional(),
        dayOffset: z.number().int().min(0).max(6).optional(),
        fixedEndTime: z
          .union([z.string().min(1), z.number().min(0).max(2880)])
          .optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => addAdhocTask(slices, args))
  )

  server.registerTool(
    'create_adhoc_from_task',
    {
      title: 'Create Ad-hoc Task from Existing Task',
      description:
        'Convert/clone an existing Task template (matching UI "Fill from Task Template") or active scheduled item ("Clone as ad-hoc") into a one-off ad-hoc task.',
      inputSchema: {
        taskId: z.string().min(1).optional(),
        taskTitle: z.string().min(1).optional(),
        instanceKey: z.string().min(1).optional(),
        startTime: timeInputSchema
          .optional()
          .describe('Optional start time; defaults to now for today or item start time when cloning'),
        title: z.string().min(1).optional().describe('Optional title override'),
        durationMinutes: z.number().positive().optional(),
        weight: z.number().optional(),
        dayOffset: z.number().int().min(0).max(6).optional(),
        sourceDayOffset: z.number().int().min(0).max(6).optional(),
        fixedEndTime: z
          .union([z.string().min(1), z.number().min(0).max(2880)])
          .optional(),
        timezone: z.string().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => createAdhocFromTask(slices, args))
  )

  server.registerTool(
    'update_adhoc_task',
    {
      title: 'Update Ad-hoc Task',
      description: 'Update an existing ad-hoc task.',
      inputSchema: {
        adhocId: z.string().min(1),
        title: z.string().min(1).optional(),
        startTime: timeInputSchema.optional(),
        durationMinutes: z.number().positive().optional(),
        weight: z.number().optional(),
        dayOffset: z.number().int().min(0).max(6).optional(),
        fixedEndTime: z
          .union([z.string().min(1), z.number().min(0).max(2880)])
          .nullable()
          .optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => updateAdhocTask(slices, args))
  )

  server.registerTool(
    'remove_adhoc_task',
    {
      title: 'Remove Ad-hoc Task',
      description: 'Remove an ad-hoc task by ID.',
      inputSchema: {
        adhocId: z.string().min(1),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args) => runWrite((slices) => removeAdhocTask(slices, args))
  )

  server.registerTool(
    'mark_task_done',
    {
      title: 'Mark Task Done',
      description:
        'Mark a scheduled task as done (by instanceKey, taskTitle, or taskId) with optional completion time.',
      inputSchema: {
        instanceKey: z.string().min(1).optional(),
        taskTitle: z.string().min(1).optional(),
        taskId: z.string().min(1).optional(),
        doneAtTime: timeInputSchema.optional(),
        dayOffset: z.number().int().min(0).max(6).optional(),
        timezone: z.string().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => markTaskDone(slices, args))
  )

  server.registerTool(
    'unmark_task_done',
    {
      title: 'Unmark Task Done',
      description: 'Revert a task back from done to active by its instanceKey.',
      inputSchema: {
        instanceKey: z.string().min(1),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => unmarkTaskDone(slices, args))
  )

  server.registerTool(
    'skip_task',
    {
      title: 'Skip or Unskip Task',
      description: 'Skip a task (and its child tasks) from the schedule, or unskip it.',
      inputSchema: {
        taskId: z.string().min(1).optional(),
        taskTitle: z.string().min(1).optional(),
        unskip: z.boolean().optional().describe('Set true to unskip instead of skip'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => skipOrUnskipTask(slices, args))
  )

  server.registerTool(
    'confirm_anchor',
    {
      title: 'Confirm Anchor Time',
      description:
        'Report actual transition time for an anchor (e.g. woke up at 7:30 AM) so downstream tasks shift accordingly.',
      inputSchema: {
        anchorId: z.string().min(1).optional(),
        anchorName: z.string().min(1).optional(),
        actualTime: timeInputSchema,
        dayOffset: z.number().int().min(0).max(6).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => confirmAnchor(slices, args))
  )

  server.registerTool(
    'trigger_recovery',
    {
      title: 'Trigger or Resolve Recovery Plan',
      description: 'Trigger or resolve a recovery plan by ID or name.',
      inputSchema: {
        planId: z.string().min(1).optional(),
        planName: z.string().min(1).optional(),
        resolve: z.boolean().optional().describe('Set true to resolve instead of trigger'),
        timezone: z.string().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => triggerOrResolveRecovery(slices, args))
  )

  server.registerTool(
    'recalculate_schedule',
    {
      title: 'Recalculate Schedule',
      description:
        'Recalculate the daily schedule from the current live clock (default) or a specified time, persisting the recalculation anchor so the web app updates.',
      inputSchema: {
        timeMinutes: timeInputSchema
          .optional()
          .describe('Optional start time override (e.g. "15:30"); omit to recalculate from now'),
        clearTimeOverride: z
          .boolean()
          .optional()
          .describe('When timeMinutes is set, reset debugTimeOverride back to live clock after recalc'),
        dayOffset: z.number().int().min(0).max(6).optional(),
        timezone: z.string().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => recalculateSchedule(slices, args))
  )

  server.registerTool(
    'commit_task',
    {
      title: 'Commit / Pin Task Start Time',
      description:
        'Pin/commit a scheduled task at its current or specified start time (updates lastCommitTime for go_to_pin).',
      inputSchema: {
        instanceKey: z.string().min(1).optional(),
        taskTitle: z.string().min(1).optional(),
        taskId: z.string().min(1).optional(),
        atTime: timeInputSchema.optional().describe('Optional pin time; defaults to now/active override'),
        dayOffset: z.number().int().min(0).max(6).optional(),
        timezone: z.string().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => commitTask(slices, args))
  )

  server.registerTool(
    'uncommit_task',
    {
      title: 'Uncommit / Unpin Task',
      description: 'Remove a pinned/committed task lock (or clear all pins with all=true).',
      inputSchema: {
        instanceKey: z.string().min(1).optional(),
        taskTitle: z.string().min(1).optional(),
        taskId: z.string().min(1).optional(),
        all: z.boolean().optional().describe('Set true to clear all active task pins'),
        dayOffset: z.number().int().min(0).max(6).optional(),
        timezone: z.string().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => uncommitTask(slices, args))
  )

  server.registerTool(
    'go_to_pin',
    {
      title: 'Go To Pin (Recalculate from Commit Time)',
      description:
        'Snap back to the active pinned/committed time (lastCommitTime) and recalculate the schedule from that pinned time.',
      inputSchema: {
        dayOffset: z.number().int().min(0).max(6).optional(),
        timezone: z.string().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => goToPin(slices, args))
  )

  server.registerTool(
    'unconfirm_anchor',
    {
      title: 'Unconfirm Anchor Time',
      description: 'Clear a manual anchor confirmation for a day (or clear all with all=true).',
      inputSchema: {
        anchorId: z.string().min(1).optional(),
        anchorName: z.string().min(1).optional(),
        dayOffset: z.number().int().min(0).max(6).optional(),
        all: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => unconfirmAnchor(slices, args))
  )

  server.registerTool(
    'set_weight_offset',
    {
      title: 'Set Task Weight Offset',
      description: 'Adjust or clear (offset=0 or null) the priority weight offset for a scheduled task instance.',
      inputSchema: {
        instanceKey: z.string().min(1).optional(),
        taskTitle: z.string().min(1).optional(),
        taskId: z.string().min(1).optional(),
        offset: z.number().nullable(),
        dayOffset: z.number().int().min(0).max(6).optional(),
        timezone: z.string().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => setWeightOffset(slices, args))
  )

  server.registerTool(
    'set_debug_date_override',
    {
      title: 'Set Debug Date Override',
      description: 'Set a simulated ISO date override (YYYY-MM-DD) for schedule resolution, or pass null to return to today.',
      inputSchema: {
        date: z.string().nullable(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => setDebugDateOverride(slices, args))
  )

  server.registerTool(
    'reset_schedule',
    {
      title: 'Reset Schedule Runtime State',
      description: 'Clear active schedule runtime state (confirmed anchors, ad-hoc tasks, skipped/done/postponed tasks, weight offsets, committed pins, lastDoneAt). Requires confirm=true.',
      inputSchema: {
        confirm: z.boolean().describe('Must be true to execute reset'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args) => runWrite((slices) => resetSchedule(slices, args))
  )

  // --- Anchors, Slots & Anchor Templates CRUD ---
  server.registerTool(
    'manage_anchor',
    {
      title: 'Manage Anchor',
      description: 'Create, update, or delete an anchor (cascade cleans templates, routine bindings, and confirmations).',
      inputSchema: {
        action: z.enum(['upsert', 'delete']),
        anchorId: z.string().min(1).optional(),
        name: z.string().optional(),
        cascade: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => manageAnchor(slices, args))
  )

  server.registerTool(
    'manage_slot',
    {
      title: 'Manage Slot',
      description: 'Create, update, or delete a time slot (cascade cleans templates and routine slotWeights).',
      inputSchema: {
        action: z.enum(['upsert', 'delete']),
        slotId: z.string().min(1).optional(),
        name: z.string().optional(),
        cascade: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => manageSlot(slices, args))
  )

  server.registerTool(
    'manage_anchor_template',
    {
      title: 'Manage Anchor Template',
      description: 'Create, update, or delete an anchor template assigning spikeTime and slotId values to anchors.',
      inputSchema: {
        action: z.enum(['upsert', 'delete']),
        templateId: z.string().min(1).optional(),
        name: z.string().optional(),
        entries: z
          .array(
            z.object({
              anchorId: z.string().min(1),
              spikeTime: timeInputSchema,
              slotId: z.string().optional(),
            })
          )
          .optional(),
        cascade: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => manageAnchorTemplate(slices, args))
  )

  // --- Calendar Events, Event Templates, Day Plans & Week Plan ---
  server.registerTool(
    'list_events',
    {
      title: 'List Calendar Events & Event Templates',
      description: 'List calendar events (optionally filtered by date range or name) and reusable event templates.',
      inputSchema: {
        fromDate: z.string().optional().describe('Inclusive YYYY-MM-DD lower bound'),
        toDate: z.string().optional().describe('Inclusive YYYY-MM-DD upper bound'),
        search: z.string().optional(),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => runRead((slices) => listEvents(slices, args))
  )

  server.registerTool(
    'create_event',
    {
      title: 'Create Calendar Event',
      description: 'Create a single-day or multi-day calendar event, optionally seeded from an event templateId, with routine suspension, weightOffset, event taskIds, and dayPlan overrides.',
      inputSchema: {
        name: z.string().min(1),
        date: z.string().min(1).describe('Start date (YYYY-MM-DD)'),
        endDate: z.string().optional().describe('Optional inclusive end date (YYYY-MM-DD)'),
        templateId: z.string().min(1).optional(),
        taskIds: z.array(z.string().min(1)).optional(),
        suspendRegular: z.boolean().optional(),
        weightOffset: z.number().optional(),
        dayPlanOverride: z.string().min(1).optional(),
        dayPlanOverrides: z.record(z.string(), z.string().min(1)).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => createEvent(slices, args))
  )

  server.registerTool(
    'update_event',
    {
      title: 'Update Calendar Event',
      description: 'Update fields on an existing calendar event. Pass null to clear optional fields.',
      inputSchema: {
        eventId: z.string().min(1),
        name: z.string().min(1).optional(),
        date: z.string().min(1).optional(),
        endDate: z.string().nullable().optional(),
        taskIds: z.array(z.string().min(1)).optional(),
        suspendRegular: z.boolean().optional(),
        weightOffset: z.number().nullable().optional(),
        dayPlanOverride: z.string().min(1).nullable().optional(),
        dayPlanOverrides: z.record(z.string(), z.string().min(1)).nullable().optional(),
        templateId: z.string().min(1).nullable().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => updateEvent(slices, args))
  )

  server.registerTool(
    'delete_event',
    {
      title: 'Delete Calendar Event',
      description: 'Delete a calendar event by ID or name.',
      inputSchema: {
        eventId: z.string().min(1).optional(),
        name: z.string().min(1).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args) => runWrite((slices) => deleteEvent(slices, args))
  )

  server.registerTool(
    'manage_event_template',
    {
      title: 'Manage Event Template',
      description: 'Create, update, or delete reusable event templates for calendar events.',
      inputSchema: {
        action: z.enum(['upsert', 'delete']),
        templateId: z.string().min(1).optional(),
        name: z.string().optional(),
        suspendRegular: z.boolean().optional(),
        weightOffset: z.number().nullable().optional(),
        taskIds: z.array(z.string().min(1)).optional(),
        dayPlanOverride: z.string().min(1).nullable().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => manageEventTemplate(slices, args))
  )

  server.registerTool(
    'manage_day_plan',
    {
      title: 'Manage Day Plans',
      description: 'List, create, update, or delete Day Plans linking an anchor templateId to routineIds.',
      inputSchema: {
        action: z.enum(['list', 'upsert', 'delete']),
        dayPlanId: z.string().min(1).optional(),
        name: z.string().optional(),
        templateId: z.string().optional(),
        routineIds: z.array(z.string().min(1)).optional(),
        cascade: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) =>
      args.action === 'list'
        ? runRead((slices) => manageDayPlan(slices, args))
        : runWrite((slices) => {
            const res = manageDayPlan(slices, args)
            if (typeof res.commitMessage !== 'string') {
              throw new Error('Unexpected missing commitMessage for manage_day_plan write')
            }
            return { ...res, commitMessage: res.commitMessage }
          })
  )

  server.registerTool(
    'set_week_plan',
    {
      title: 'Set Week Plan',
      description: 'Assign day plans to weekdays (0=Sunday..6=Saturday), either one dayOfWeek or a batch days map. Pass null to clear a day.',
      inputSchema: {
        dayOfWeek: z.number().int().min(0).max(6).optional(),
        dayPlanId: z.string().nullable().optional(),
        days: z.record(z.string(), z.string().nullable()).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => setWeekPlan(slices, args))
  )

  // --- Obligations ---
  server.registerTool(
    'list_obligations',
    {
      title: 'List Obligations',
      description: 'List obligations enriched with resolvedDeadline, daysRemaining, activeBracket, task/block names, and completion keys.',
      inputSchema: {
        enabledOnly: z.boolean().optional(),
        search: z.string().optional(),
        date: z.string().optional().describe('Optional YYYY-MM-DD reference date'),
        timezone: z.string().optional(),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => runRead((slices) => listObligations(slices, args))
  )

  server.registerTool(
    'create_obligation',
    {
      title: 'Create Obligation',
      description: 'Create a one-time or recurring obligation with tasks, optional blockIds, deadline/startDate, recurrence settings, and urgency weightBrackets.',
      inputSchema: {
        name: z.string().min(1),
        tasks: z.array(obligationTaskSchema).optional(),
        blockIds: z.array(z.string().min(1)).optional(),
        deadline: z.string().optional().describe('YYYY-MM-DD deadline date'),
        startDate: z.string().optional().describe('YYYY-MM-DD activation start date'),
        weightBrackets: z.array(weightBracketSchema).optional(),
        recurrence: obligationRecurrenceSchema.optional(),
        recurrenceMonth: z.number().int().min(0).max(11).optional(),
        recurrenceDayOfMonth: z.number().int().min(1).max(31).optional(),
        monthlyType: monthlyRecurrenceTypeSchema.optional(),
        recurrenceWeekOfMonth: weekOfMonthSchema.optional(),
        recurrenceDayOfWeek: dayOfWeekSelectionSchema.optional(),
        enabled: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => createObligation(slices, args))
  )

  server.registerTool(
    'update_obligation',
    {
      title: 'Update Obligation',
      description: 'Update an existing obligation. Pass null to clear optional fields.',
      inputSchema: {
        obligationId: z.string().min(1),
        name: z.string().min(1).optional(),
        tasks: z.array(obligationTaskSchema).optional(),
        blockIds: z.array(z.string().min(1)).nullable().optional(),
        deadline: z.string().nullable().optional(),
        startDate: z.string().nullable().optional(),
        weightBrackets: z.array(weightBracketSchema).optional(),
        recurrence: obligationRecurrenceSchema.optional(),
        recurrenceMonth: z.number().int().min(0).max(11).nullable().optional(),
        recurrenceDayOfMonth: z.number().int().min(1).max(31).nullable().optional(),
        monthlyType: monthlyRecurrenceTypeSchema.nullable().optional(),
        recurrenceWeekOfMonth: weekOfMonthSchema.nullable().optional(),
        recurrenceDayOfWeek: dayOfWeekSelectionSchema.nullable().optional(),
        enabled: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => updateObligation(slices, args))
  )

  server.registerTool(
    'delete_obligation',
    {
      title: 'Delete Obligation',
      description: 'Delete an obligation by ID or name (and by default clear its done markers).',
      inputSchema: {
        obligationId: z.string().min(1).optional(),
        name: z.string().min(1).optional(),
        cascade: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args) => runWrite((slices) => deleteObligation(slices, args))
  )

  server.registerTool(
    'clear_obligation_done',
    {
      title: 'Clear Obligation Done Markers',
      description: 'Clear done keys for a specific obligation (by ID or name) or all obligations (all=true).',
      inputSchema: {
        obligationId: z.string().min(1).optional(),
        name: z.string().min(1).optional(),
        all: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => clearObligationDone(slices, args))
  )

  // --- Recovery Plans CRUD ---
  server.registerTool(
    'list_recovery_plans',
    {
      title: 'List Recovery Plans',
      description: 'List recovery plans with resolved task/block names and active done markers.',
      inputSchema: {
        triggeredOnly: z.boolean().optional(),
        search: z.string().optional(),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => runRead((slices) => listRecoveryPlans(slices, args))
  )

  server.registerTool(
    'create_recovery_plan',
    {
      title: 'Create Recovery Plan',
      description: 'Create a manual or auto-triggered recovery plan with escalating baseTimeCurve, growthRate, and saturationLimit.',
      inputSchema: {
        name: z.string().min(1),
        taskIds: z.array(z.string().min(1)).optional(),
        blockIds: z.array(z.string().min(1)).optional(),
        triggerType: z.enum(['manual', 'auto']).optional(),
        autoCondition: autoTriggerConditionSchema.optional(),
        baseTimeCurve: z.array(weightPointSchema).optional(),
        growthRate: z.number().nonnegative().optional(),
        saturationLimit: z.number().positive().optional(),
        triggered: z.boolean().optional(),
        triggeredAt: z.string().optional().describe('YYYY-MM-DD triggered date'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => createRecoveryPlan(slices, args))
  )

  server.registerTool(
    'update_recovery_plan',
    {
      title: 'Update Recovery Plan',
      description: 'Update an existing recovery plan. Pass null to clear optional fields.',
      inputSchema: {
        planId: z.string().min(1),
        name: z.string().min(1).optional(),
        taskIds: z.array(z.string().min(1)).optional(),
        blockIds: z.array(z.string().min(1)).optional(),
        triggerType: z.enum(['manual', 'auto']).optional(),
        autoCondition: autoTriggerConditionSchema.nullable().optional(),
        baseTimeCurve: z.array(weightPointSchema).optional(),
        growthRate: z.number().nonnegative().optional(),
        saturationLimit: z.number().positive().optional(),
        triggered: z.boolean().optional(),
        triggeredAt: z.string().nullable().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => updateRecoveryPlan(slices, args))
  )

  server.registerTool(
    'delete_recovery_plan',
    {
      title: 'Delete Recovery Plan',
      description: 'Delete a recovery plan by ID or name (and by default clear its done markers).',
      inputSchema: {
        planId: z.string().min(1).optional(),
        planName: z.string().min(1).optional(),
        cascade: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args) => runWrite((slices) => deleteRecoveryPlan(slices, args))
  )

  server.registerTool(
    'clear_recovery_done',
    {
      title: 'Clear Recovery Done Markers',
      description: 'Clear done keys for a specific recovery plan (by ID or name) or all recovery plans (all=true).',
      inputSchema: {
        planId: z.string().min(1).optional(),
        planName: z.string().min(1).optional(),
        all: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => clearRecoveryDone(slices, args))
  )

  // --- Rot Track ---
  server.registerTool(
    'list_rot_entries',
    {
      title: 'List Rot Entries',
      description: 'List rot track entries (optional lastNDays or ISO date range filter) with suspended task titles.',
      inputSchema: {
        lastNDays: z.number().positive().optional(),
        fromDate: z.string().optional(),
        toDate: z.string().optional(),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => runRead((slices) => listRotEntries(slices, args))
  )

  server.registerTool(
    'manage_rot_entry',
    {
      title: 'Manage Rot Entry',
      description: 'Add, update, or delete a rot track entry recording date, optional partial time window, suspended tasks, and notes.',
      inputSchema: {
        action: z.enum(['add', 'update', 'delete']),
        entryId: z.string().min(1).optional(),
        date: z.string().optional().describe('YYYY-MM-DD (defaults to today on add)'),
        startTime: timeInputSchema.nullable().optional(),
        endTime: timeInputSchema.nullable().optional(),
        suspendedTaskIds: z.array(z.string().min(1)).optional(),
        note: z.string().nullable().optional(),
        timezone: z.string().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => manageRotEntry(slices, args))
  )

  // --- Kitchen, Recipes, Pantry Inventory & Shopping List Tools ---

  server.registerTool(
    'list_eating_slots',
    {
      title: 'List Eating Slots',
      description: 'List configurable meal/eating slots (e.g. Breakfast, Post-Workout, Lunch, Dinner) ordered by time.',
      annotations: { readOnlyHint: true },
    },
    async () => runRead((slices) => listEatingSlots(slices))
  )

  server.registerTool(
    'manage_eating_slots',
    {
      title: 'Manage Eating Slots',
      description: 'Create, update, reorder, or delete configurable meal eating slots.',
      inputSchema: {
        action: z.enum(['upsert', 'delete', 'reorder']),
        slotId: z.string().optional().describe('Slot ID to update, delete, or custom slug on create'),
        name: z.string().optional(),
        scheduledTime: z.string().optional().describe('HH:MM 24h target time'),
        icon: z.string().optional(),
        orderedSlotIds: z.array(z.string()).optional().describe('Full slot ID order for reorder'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => manageEatingSlots(slices, args))
  )

  server.registerTool(
    'list_ingredients',
    {
      title: 'List Ingredients & Inventory',
      description: 'List kitchen ingredients with current weighed stockQuantity, expiry, shelf life, and effective scaling rule.',
      inputSchema: {
        search: z.string().optional(),
        category: z.string().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => runRead((slices) => listIngredients(slices, args))
  )

  server.registerTool(
    'upsert_ingredient',
    {
      title: 'Create or Update Ingredient',
      description: 'Create or update an ingredient with weighed stockQuantity, unit (g/ml/pcs), category, shelfLifeDays, expiresAt (YYYY-MM-DD), and defaultScaling rule.',
      inputSchema: {
        ingredientId: z.string().optional(),
        name: z.string().optional(),
        category: z.string().optional(),
        unit: z.string().optional(),
        stockQuantity: z.number().nonnegative().optional(),
        shelfLifeDays: z.number().int().positive().nullable().optional(),
        expiresAt: z.string().nullable().optional().describe('Explicit YYYY-MM-DD expiry date or null to clear'),
        defaultScaling: scalingRuleSchema.nullable().optional(),
        notes: z.string().nullable().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) =>
      runWrite((slices) =>
        upsertIngredient(slices, {
          ...args,
          ...(args.defaultScaling !== undefined
            ? { defaultScaling: toScalingRule(args.defaultScaling) }
            : {}),
        })
      )
  )

  server.registerTool(
    'delete_ingredient',
    {
      title: 'Delete Ingredient',
      description: 'Delete an ingredient by ID or name (optionally cascading out of recipes, default true).',
      inputSchema: {
        ingredientId: z.string().optional(),
        ingredientName: z.string().optional(),
        cascade: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args) => runWrite((slices) => deleteIngredient(slices, args))
  )

  server.registerTool(
    'update_pantry_stock',
    {
      title: 'Update Pantry Stock (Weigh-In / Adjust)',
      description: 'Batch update leftover grocery weights from a weighing machine (stockQuantity) or relative delta (+/-), plus optional expiry.',
      inputSchema: {
        updates: z
          .array(
            z.object({
              ingredientId: z.string().optional(),
              ingredientName: z.string().optional(),
              stockQuantity: z.number().nonnegative().optional().describe('Absolute weighed quantity'),
              delta: z.number().optional().describe('Relative adjustment (+/-)'),
              expiresAt: z.string().nullable().optional(),
              shelfLifeDays: z.number().int().positive().nullable().optional(),
            })
          )
          .min(1),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => updatePantryStock(slices, args))
  )

  server.registerTool(
    'list_recipes',
    {
      title: 'List Recipes',
      description: 'List recipes with 1-person normal & min ingredient quantities and resolved scaling rules.',
      inputSchema: {
        mealGroup: z.string().optional(),
        search: z.string().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => runRead((slices) => listRecipes(slices, args))
  )

  server.registerTool(
    'upsert_recipe',
    {
      title: 'Create or Update Recipe',
      description: 'Create or update a dish with 1-person baseline ingredient quantities (normal quantity + optional minQuantity + optional per-ingredient scaling).',
      inputSchema: {
        recipeId: z.string().optional(),
        title: z.string().optional(),
        mealGroup: z.string().optional(),
        prepTimeMinutes: z.number().int().nonnegative().nullable().optional(),
        calories: z.number().nonnegative().nullable().optional(),
        notes: z.string().nullable().optional(),
        ingredients: z
          .array(
            z.object({
              ingredientId: z.string().optional(),
              ingredientName: z.string().optional(),
              quantity: z.number().positive().describe('Normal 1-person weighed quantity'),
              minQuantity: z.number().nonnegative().optional().describe('Minimum 1-person quantity before a wall warning triggers'),
              scaling: scalingRuleSchema.optional(),
            })
          )
          .optional(),
        prePrepItems: z
          .array(
            z.object({
              prePrepId: z.string().min(1),
              quantity: z.number().positive(),
            })
          )
          .optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) =>
      runWrite((slices) =>
        upsertRecipe(slices, {
          ...args,
          ...(args.ingredients
            ? {
                ingredients: args.ingredients.map((row) => ({
                  ...row,
                  ...(row.scaling ? { scaling: toScalingRule(row.scaling) ?? undefined } : {}),
                })),
              }
            : {}),
        })
      )
  )

  server.registerTool(
    'delete_recipe',
    {
      title: 'Delete Recipe',
      description: 'Delete a recipe and remove it from weekly slots and date overrides.',
      inputSchema: {
        recipeId: z.string().optional(),
        recipeTitle: z.string().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args) => runWrite((slices) => deleteRecipe(slices, args))
  )

  server.registerTool(
    'get_menu_plan',
    {
      title: 'Get Menu Plan',
      description: 'Inspect planned meals for specific dates (resolving dateOverrides over Mon-Sun weekPlan) with scaled ingredient quantities for each slot.',
      inputSchema: {
        date: z.string().optional().describe('YYYY-MM-DD start date'),
        dayIndex: z.number().int().min(0).max(6).optional().describe('0=Mon..6=Sun (ignored if date provided)'),
        daysCount: z.number().int().min(1).max(14).optional().describe('Number of days (default 1)'),
        timezone: z.string().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => runRead((slices) => getMenuPlan(slices, args))
  )

  server.registerTool(
    'set_meal_slot',
    {
      title: 'Set Meal Slot / People Scaling',
      description: 'Assign/remove/replace dishes in an eating slot and optionally set peopleCount or scaleFactorOverride for either a recurring weekday or a one-off date override.',
      inputSchema: {
        slotId: z.string().optional(),
        slotName: z.string().optional(),
        date: z.string().optional().describe('YYYY-MM-DD for a one-off dateOverride'),
        dayIndex: z.number().int().min(0).max(6).optional().describe('0=Mon..6=Sun recurring weekday'),
        action: z
          .enum(['add', 'remove', 'replace', 'update_scaling', 'clear_date_override'])
          .optional()
          .describe('Default: replace (use add/remove/update_scaling/clear_date_override as needed)'),
        recipeIds: z.array(z.string()).optional(),
        recipeTitles: z.array(z.string()).optional(),
        peopleCount: z.number().positive().optional(),
        scaleFactorOverride: z.number().positive().nullable().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => setMealSlot(slices, args))
  )

  server.registerTool(
    'mark_meal_cooked',
    {
      title: 'Mark Meal Cooked (Deduct Stock)',
      description: 'Record cooking a planned slot and automatically deduct scaled ingredient usage (or exact weighed usedOverrides) from inventory.',
      inputSchema: {
        slotId: z.string().optional(),
        slotName: z.string().optional(),
        date: z.string().optional().describe('YYYY-MM-DD (defaults to today in configured timezone)'),
        peopleCountOverride: z.number().positive().optional(),
        usedOverrides: z
          .array(
            z.object({
              ingredientId: z.string().optional(),
              ingredientName: z.string().optional(),
              quantityUsed: z.number().nonnegative(),
            })
          )
          .optional(),
        timezone: z.string().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => markMealCooked(slices, args))
  )

  server.registerTool(
    'get_kitchen_overview',
    {
      title: 'Get Kitchen Runway, Wall Warnings & Shopping List',
      description: 'Run the multi-day Auto-Stretch pantry simulation returning ingredient runway days, minimum-requirement Wall warnings, Tight slots, perishable surplus before expiry, and the horizon Shopping List.',
      inputSchema: {
        horizonDays: z.number().int().min(1).max(30).optional().describe('Simulation & shopping horizon (defaults to saved shoppingList.horizonDays or 7)'),
        baseDate: z.string().optional().describe('YYYY-MM-DD start date (defaults to today)'),
        timezone: z.string().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => runRead((slices) => getKitchenOverview(slices, args))
  )

  server.registerTool(
    'manage_shopping_list',
    {
      title: 'Manage Shopping List',
      description: 'Configure shopping horizonDays, check off planned/manual grocery items with optional boughtQty, add/remove manual items, or restock checked items into inventory.',
      inputSchema: {
        action: z.enum(['set_horizon', 'toggle_item', 'add_manual', 'remove_manual', 'apply_purchased']),
        horizonDays: z.number().int().min(1).max(30).optional(),
        ingredientId: z.string().optional(),
        ingredientName: z.string().optional(),
        checked: z.boolean().optional(),
        boughtQty: z.number().nonnegative().optional(),
        manualItemId: z.string().optional(),
        name: z.string().optional(),
        quantity: z.number().positive().optional(),
        unit: z.string().optional(),
        timezone: z.string().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => manageShoppingList(slices, args))
  )

  server.registerTool(
    'manage_pre_prep',
    {
      title: 'Manage Pre-Prep Items',
      description: 'List, create, update, or delete kitchen pre-prep items (cascade removes deleted item references from recipes).',
      inputSchema: {
        action: z.enum(['list', 'upsert', 'delete']),
        prePrepId: z.string().min(1).optional(),
        name: z.string().optional(),
        unit: z.string().optional(),
        stockQuantity: z.number().nonnegative().nullable().optional(),
        shelfLifeDays: z.number().int().positive().nullable().optional(),
        notes: z.string().nullable().optional(),
        cascade: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) =>
      args.action === 'list'
        ? runRead((slices) => managePrePrep(slices, args))
        : runWrite((slices) => {
            const res = managePrePrep(slices, args)
            if (typeof res.commitMessage !== 'string') {
              throw new Error('Unexpected missing commitMessage for manage_pre_prep write')
            }
            return { ...res, commitMessage: res.commitMessage }
          })
  )

  server.registerTool(
    'manage_day_menu_templates',
    {
      title: 'Manage Day Menu Templates',
      description: 'List reusable day menu templates, save a weekday plan as a template, apply a template to a weekday (0=Mon..6=Sun), or delete a template.',
      inputSchema: {
        action: z.enum(['list', 'save_from_day', 'apply_to_day', 'delete']),
        dayIndex: z.number().int().min(0).max(6).optional().describe('0=Mon..6=Sun'),
        templateId: z.string().min(1).optional(),
        name: z.string().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) =>
      args.action === 'list'
        ? runRead((slices) => manageDayMenuTemplates(slices, args))
        : runWrite((slices) => {
            const res = manageDayMenuTemplates(slices, args)
            if (typeof res.commitMessage !== 'string') {
              throw new Error('Unexpected missing commitMessage for manage_day_menu_templates write')
            }
            return { ...res, commitMessage: res.commitMessage }
          })
  )

  // --- Personal Rules (Category Tree, Master List & Internalized Toggle) ---

  server.registerTool(
    'list_rules',
    {
      title: 'List Personal Rules (Tree & Master List)',
      description:
        'List personal rules organized both as a nested category tree (with recursive internalized/total stats) and a flat masterList with categoryPath breadcrumbs. Supports search, category filtering (including descendants), and internalized filtering.',
      inputSchema: {
        search: z.string().optional(),
        categoryId: z.string().min(1).optional(),
        categoryPath: z.string().min(1).optional().describe('Category path like "Health > Sleep"'),
        uncategorizedOnly: z.boolean().optional(),
        includeDescendants: z.boolean().optional().describe('Include subcategory rules when filtering by category (default true)'),
        internalized: z.boolean().optional(),
        view: z.enum(['both', 'tree', 'master']).optional(),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => runRead((slices) => listRules(slices, args))
  )

  server.registerTool(
    'manage_rule_category',
    {
      title: 'Manage Rule Category Tree',
      description:
        'Create, rename, reparent (cycle-checked), reorder, or delete rule categories. categoryPath/parentPath accept "Parent > Child" paths and auto-create intermediate categories on upsert.',
      inputSchema: {
        action: z.enum(['upsert', 'delete']),
        categoryId: z.string().min(1).optional(),
        name: z.string().optional(),
        categoryPath: z.string().optional().describe('Full path like "Health > Sleep > Night"'),
        parentId: z.string().nullable().optional(),
        parentPath: z.string().nullable().optional(),
        description: z.string().nullable().optional(),
        order: z.number().int().optional(),
        mode: z
          .enum(['promote', 'uncategorize', 'cascade'])
          .optional()
          .describe('On delete: promote children & rules up (default), uncategorize rules, or cascade delete subtree'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => manageRuleCategory(slices, args))
  )

  server.registerTool(
    'create_rule',
    {
      title: 'Create Personal Rule',
      description:
        'Add a personal rule under a categoryId, categoryPath (e.g. "Health > Sleep"), categoryName, or null (Uncategorized), including optional mistake, learning, and realization source fields explaining why the rule exists. Set createCategoryIfMissing=true to create nested category paths on the fly.',
      inputSchema: {
        title: z.string().min(1),
        description: z.string().optional(),
        mistake: z.string().optional().describe('Mistake or incident that prompted this rule'),
        learning: z.string().optional().describe('Takeaway learned from the mistake'),
        realization: z.string().optional().describe('Core realization explaining why this rule matters'),
        mistakeCount: z.number().int().nonnegative().optional().describe('How many times the mistake was repeated'),
        categoryId: z.string().nullable().optional(),
        categoryPath: z.string().nullable().optional(),
        categoryName: z.string().nullable().optional(),
        createCategoryIfMissing: z.boolean().optional(),
        internalized: z.boolean().optional(),
        order: z.number().int().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => createRule(slices, args))
  )

  server.registerTool(
    'update_rule',
    {
      title: 'Update Personal Rule',
      description: 'Edit a rule statement, notes, mistake/learning/realization source fields, category, order, or internalized state (lookup by ruleId or matchTitle). Pass null to clear optional text fields.',
      inputSchema: {
        ruleId: z.string().min(1).optional(),
        matchTitle: z.string().min(1).optional(),
        title: z.string().min(1).optional(),
        description: z.string().nullable().optional(),
        mistake: z.string().nullable().optional(),
        learning: z.string().nullable().optional(),
        realization: z.string().nullable().optional(),
        mistakeCount: z.number().int().nonnegative().nullable().optional(),
        categoryId: z.string().nullable().optional(),
        categoryPath: z.string().nullable().optional(),
        categoryName: z.string().nullable().optional(),
        createCategoryIfMissing: z.boolean().optional(),
        internalized: z.boolean().optional(),
        order: z.number().int().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => updateRule(slices, args))
  )

  server.registerTool(
    'toggle_rule_internalized',
    {
      title: 'Toggle Rule Internalized',
      description: 'Toggle whether a personal rule is internalized (or pass internalized=true/false explicitly).',
      inputSchema: {
        ruleId: z.string().min(1).optional(),
        title: z.string().min(1).optional(),
        internalized: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => toggleRuleInternalized(slices, args))
  )

  server.registerTool(
    'log_rule_mistake',
    {
      title: 'Log Repeated Mistake for Rule',
      description:
        'Log another repeat occurrence of the mistake behind a rule (increments mistakeCount and adds a dated event with optional note), directly set the count (setCount), or remove an event (removeEventId).',
      inputSchema: {
        ruleId: z.string().min(1).optional(),
        title: z.string().min(1).optional(),
        date: z.string().optional().describe('YYYY-MM-DD (defaults to today)'),
        note: z.string().optional().describe('Optional note on what happened this time'),
        setCount: z.number().int().nonnegative().optional().describe('Directly set mistakeCount instead of appending an event'),
        removeEventId: z.string().min(1).optional().describe('Remove a previously logged mistake event ID and decrement count'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => logRuleMistake(slices, args))
  )

  server.registerTool(
    'delete_rule',
    {
      title: 'Delete Personal Rule',
      description: 'Delete a personal rule by ruleId or title.',
      inputSchema: {
        ruleId: z.string().min(1).optional(),
        title: z.string().min(1).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args) => runWrite((slices) => deleteRule(slices, args))
  )

  server.registerTool(
    'organize_rules',
    {
      title: 'Organize Rules & Category Tree (Batch)',
      description:
        'Atomically ensure nested category paths, reparent/reorder categories (cycle-checked), and move/update rules across the category tree in a single write.',
      inputSchema: {
        ensureCategoryPaths: z.array(z.string().min(1)).optional(),
        reparentCategories: z
          .array(
            z.object({
              categoryId: z.string().min(1).optional(),
              categoryPath: z.string().min(1).optional(),
              parentId: z.string().nullable().optional(),
              parentPath: z.string().nullable().optional(),
              order: z.number().int().optional(),
            })
          )
          .optional(),
        moveRules: z
          .array(
            z.object({
              ruleId: z.string().min(1).optional(),
              title: z.string().min(1).optional(),
              categoryId: z.string().nullable().optional(),
              categoryPath: z.string().nullable().optional(),
              order: z.number().int().optional(),
              internalized: z.boolean().optional(),
            })
          )
          .optional(),
        createMissingCategories: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => runWrite((slices) => organizeRules(slices, args))
  )

  return server
}

async function main() {
  const server = createToLiveMcpServer()
  const transport = new StdioServerTransport()
  await server.connect(transport)
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectRun) {
  main().catch((err) => {
    console.error('to-live-mcp fatal error:', err)
    process.exit(1)
  })
}
