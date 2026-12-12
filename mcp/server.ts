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
  recalculateSchedule,
  removeAdhocTask,
  skipOrUnskipTask,
  triggerOrResolveRecovery,
  uncommitTask,
  unmarkTaskDone,
  updateAdhocTask,
} from './scheduleOps.ts'
import type { IngredientScalingRule } from '../src/types/menu.ts'
import {
  deleteIngredient,
  deleteRecipe,
  getKitchenOverview,
  getMenuPlan,
  listEatingSlots,
  listIngredients,
  listRecipes,
  manageEatingSlots,
  manageShoppingList,
  markMealCooked,
  setMealSlot,
  updatePantryStock,
  upsertIngredient,
  upsertRecipe,
} from './kitchenOps.ts'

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
        'List anchors, slots, and anchor templates so you can look up valid anchorId and slotId values for routines.',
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
      description: 'List routines with attached blocks, anchors, and effective ordered tasks.',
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
      description: 'Get full details of a routine by ID, including effective task order and configs.',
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
        'Update or reset per-task overrides (duration, relativeWeight, slotWeights, idealTime, expiry, label) inside a routine.',
      inputSchema: {
        routineId: z.string().min(1),
        taskId: z.string().min(1),
        reset: z.boolean().optional().describe('Set true to clear all overrides for this task'),
        titleOverride: z.string().nullable().optional(),
        durationMinutes: z.number().positive().nullable().optional(),
        minDurationMinutes: z.number().positive().nullable().optional(),
        relativeWeight: z.number().nullable().optional(),
        slotWeights: z.record(z.string(), z.array(slotWeightPointSchema)).nullable().optional(),
        fallbackWeight: z.number().nullable().optional(),
        expiresAfterMinutes: z.number().nonnegative().nullable().optional(),
        idealTime: z.number().min(0).max(1439).nullable().optional(),
        idealEndTime: z.number().min(0).max(2880).nullable().optional(),
        selectedAlterEgoId: z.string().nullable().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => runWrite((slices) => setRoutineTaskConfig(slices, args))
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
        'List day plans, week plan, calendar events, obligations, recovery plans, ad-hoc tasks, and anchor confirmations.',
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
