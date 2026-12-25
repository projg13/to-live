import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createToLiveMcpServer } from '../mcp/server.ts'
import { createToLiveHttpApp } from '../mcp/httpServer.ts'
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
} from '../mcp/scheduleOps.ts'
import {
  loadStateEnvelope,
  saveStateEnvelope,
  type StateBackendConfig,
} from '../mcp/stateStore.ts'
import {
  createBlock,
  createRoutine,
  createTask,
  deleteBlock,
  deleteRoutine,
  deleteTask,
  extractDomainSlices,
  listAnchorsAndSlots,
  persistDomainSlices,
  removeBlockEntry,
  reorderRoutineTasks,
  setRoutineTaskConfig,
  updateBlock,
  updateTask,
  upsertBlockEntry,
} from '../mcp/operations.ts'

async function withTempDir(fn: (dir: string) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'to-live-mcp-test-'))
  try {
    await fn(dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

test('Task, Block (with DAG validation), and Routine operations roundtrip cleanly', async () => {
  await withTempDir(async (dir) => {
    const filePath = path.join(dir, 'backup-state.json')
    const initialBackup = {
      'to-live-anchors': JSON.stringify({
        state: {
          anchors: [{ id: 'a-wake', name: 'Wake' }],
          slots: [{ id: 's-morning', name: 'Morning', startAnchorId: 'a-wake', endAnchorId: 'a-wake' }],
          templates: [],
        },
        version: 2,
      }),
      'to-live-settings': JSON.stringify({
        state: { githubOwner: 'owner', githubRepo: 'repo', githubToken: 'secret-token' },
      }),
    }
    await fs.writeFile(filePath, JSON.stringify(initialBackup), 'utf8')

    const cfg: StateBackendConfig = { stateFile: filePath }
    const env = await loadStateEnvelope(cfg)
    const slices = extractDomainSlices(env)

    // Anchors read
    assert.equal(listAnchorsAndSlots(slices).anchors.length, 1)

    // Create & update tasks
    const { task: t1 } = createTask(slices, { title: 'Brush', durationMinutes: 10, weight: 900 })
    const { task: t2 } = createTask(slices, {
      title: 'Protein',
      durationMinutes: 5,
      weight: 100,
      minDurationMinutes: 5,
    })
    assert.equal(t1.knobs.isMother, false)
    updateTask(slices, { taskId: t2.id, title: 'Drink Protein', weight: 120 })

    // Create block & enforce DAG cycle rejection
    const { block: b1 } = createBlock(slices, {
      name: 'Morning',
      entries: [
        { taskId: t1.id, order: 0 },
        { taskId: t2.id, order: 1, requires: [t1.id] },
      ],
    })
    assert.equal(b1.entries.length, 2)
    assert.throws(
      () =>
        updateBlock(slices, {
          blockId: b1.id,
          entries: [
            { taskId: t1.id, order: 0, requires: [t2.id] },
            { taskId: t2.id, order: 1, requires: [t1.id] },
          ],
        }),
      /Circular dependency/
    )

    // Create routine, reorder tasks + apply relative weights, set per-task config
    const { routine: r1 } = createRoutine(slices, {
      name: 'Morning Routine',
      baseWeight: 100,
      blockConfigs: [{ blockId: b1.id, anchorId: 'a-wake' }],
    })
    const { routine: reordered } = reorderRoutineTasks(slices, {
      routineId: r1.id,
      taskOrder: [t2.id, t1.id],
      applyRelativeWeights: true,
      weightStep: 10,
    })
    assert.deepEqual(reordered.taskOrder, [t2.id, t1.id])
    assert.equal(reordered.orderedTasks[0].relativeWeight, 10)
    assert.equal(reordered.orderedTasks[1].relativeWeight, 0)

    const { routine: configured } = setRoutineTaskConfig(slices, {
      routineId: r1.id,
      taskId: t1.id,
      durationMinutes: 12,
      titleOverride: 'Brush Thoroughly',
    })
    assert.equal(configured.orderedTasks[1].durationMinutes, 12)
    assert.equal(configured.orderedTasks[1].title, 'Brush Thoroughly')

    // Persist and verify to-live-settings is preserved untouched
    persistDomainSlices(env, slices)
    await saveStateEnvelope(env, 'test roundtrip', cfg)
    const savedRaw = JSON.parse(await fs.readFile(filePath, 'utf8')) as Record<string, string>
    assert.equal(savedRaw['to-live-settings'], initialBackup['to-live-settings'])

    // Upsert/remove entry & cascading deletes
    upsertBlockEntry(slices, { blockId: b1.id, taskId: t2.id, isBackground: true })
    removeBlockEntry(slices, { blockId: b1.id, taskId: t1.id })
    assert.equal(slices.blocks.state.blocks[0].entries.length, 1)
    assert.equal(slices.blocks.state.blocks[0].entries[0].requires, undefined)

    deleteTask(slices, { taskId: t2.id })
    assert.equal(slices.blocks.state.blocks[0].entries.length, 0)
    assert.equal(slices.routines.state.routines[0].taskOrder, undefined)

    deleteBlock(slices, { blockId: b1.id })
    assert.equal(slices.routines.state.routines[0].blockConfigs.length, 0)

    slices.planner.state.dayPlans.push({
      id: 'dp-1',
      name: 'Workday',
      templateId: '',
      routineIds: [r1.id],
    })
    deleteRoutine(slices, { routineId: r1.id })
    assert.deepEqual(slices.planner.state.dayPlans[0].routineIds, [])
  })
})

test('MCP protocol server handles AppSnapshot format end-to-end', async () => {
  await withTempDir(async (dir) => {
    const filePath = path.join(dir, 'snapshot.json')
    const snapshot = {
      _meta: { exportedAt: '2026-12-12T00:00:00.000Z', version: 1, type: 'full-state' },
      stores: {
        'to-live-anchors': {
          state: { anchors: [{ id: 'a-1', name: 'Wake' }], slots: [], templates: [] },
          version: 2,
        },
        'to-live-tasks': { state: { tasks: [] }, version: 4 },
        'to-live-blocks': { state: { blocks: [] }, version: 2 },
        'to-live-routines': { state: { routines: [] }, version: 2 },
      },
    }
    await fs.writeFile(filePath, JSON.stringify(snapshot), 'utf8')

    const prevStateFile = process.env.TO_LIVE_STATE_FILE
    process.env.TO_LIVE_STATE_FILE = filePath

    const server = createToLiveMcpServer()
    const client = new Client({ name: 'test-client', version: '1.0.0' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()

    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

      const { tools } = await client.listTools()
      assert.equal(tools.length, 85)
      assert.ok(tools.some((t) => t.name === 'list_rules'))
      assert.ok(tools.some((t) => t.name === 'log_rule_mistake'))
      assert.ok(tools.some((t) => t.name === 'manage_rule_category'))
      assert.ok(tools.some((t) => t.name === 'toggle_rule_internalized'))
      assert.ok(tools.some((t) => t.name === 'organize_rules'))
      assert.ok(tools.some((t) => t.name === 'list_events'))
      assert.ok(tools.some((t) => t.name === 'create_event'))
      assert.ok(tools.some((t) => t.name === 'list_obligations'))
      assert.ok(tools.some((t) => t.name === 'create_obligation'))
      assert.ok(tools.some((t) => t.name === 'create_recovery_plan'))
      assert.ok(tools.some((t) => t.name === 'manage_rot_entry'))
      assert.ok(tools.some((t) => t.name === 'manage_anchor'))
      assert.ok(tools.some((t) => t.name === 'manage_pre_prep'))
      assert.ok(tools.some((t) => t.name === 'manage_day_menu_templates'))
      assert.ok(tools.some((t) => t.name === 'reorder_routine_tasks'))
      assert.ok(tools.some((t) => t.name === 'get_schedule'))
      assert.ok(tools.some((t) => t.name === 'confirm_anchor'))
      assert.ok(tools.some((t) => t.name === 'recalculate_schedule'))
      assert.ok(tools.some((t) => t.name === 'go_to_pin'))
      assert.ok(tools.some((t) => t.name === 'create_adhoc_from_task'))
      assert.ok(tools.some((t) => t.name === 'list_eating_slots'))
      assert.ok(tools.some((t) => t.name === 'update_pantry_stock'))
      assert.ok(tools.some((t) => t.name === 'upsert_recipe'))
      assert.ok(tools.some((t) => t.name === 'set_meal_slot'))
      assert.ok(tools.some((t) => t.name === 'mark_meal_cooked'))
      assert.ok(tools.some((t) => t.name === 'get_kitchen_overview'))
      assert.ok(tools.some((t) => t.name === 'manage_shopping_list'))

      const tRes = await client.callTool({
        name: 'create_task',
        arguments: { title: 'Deep Work', durationMinutes: 90, weight: 200 },
      })
      const tPayload = JSON.parse((tRes.content as { text: string }[])[0].text)
      const taskId = tPayload.task.id as string

      const bRes = await client.callTool({
        name: 'create_block',
        arguments: { name: 'Focus Block', entries: [{ taskId }] },
      })
      const bPayload = JSON.parse((bRes.content as { text: string }[])[0].text)
      const blockId = bPayload.block.id as string

      const rRes = await client.callTool({
        name: 'create_routine',
        arguments: {
          name: 'Workday Morning',
          blockConfigs: [{ blockId, anchorId: 'a-1' }],
        },
      })
      assert.equal(rRes.isError, undefined)

      const listRes = await client.callTool({ name: 'list_routines', arguments: {} })
      const listPayload = JSON.parse((listRes.content as { text: string }[])[0].text)
      assert.equal(listPayload.data.length, 1)
      assert.equal(listPayload.data[0].orderedTasks[0].title, 'Deep Work')

      // Verify outer AppSnapshot format was preserved on disk
      const persisted = JSON.parse(await fs.readFile(filePath, 'utf8')) as {
        _meta: { type: string }
        stores: Record<string, { state: unknown }>
      }
      assert.equal(persisted._meta.type, 'full-state')
      assert.ok(persisted.stores['to-live-routines'].state)
    } finally {
      await Promise.all([client.close(), server.close()])
      if (prevStateFile === undefined) delete process.env.TO_LIVE_STATE_FILE
      else process.env.TO_LIVE_STATE_FILE = prevStateFile
    }
  })
})

async function getFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close((err) => (err ? reject(err) : resolve(port)))
    })
  })
}

function parseMcpJsonResponse(rawBody: string, contentType: string | null): Record<string, unknown> {
  if (contentType?.includes('text/event-stream')) {
    const dataLines = rawBody
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter(Boolean)
    assert.ok(dataLines.length > 0, `Expected SSE data lines in: ${rawBody}`)
    return JSON.parse(dataLines[dataLines.length - 1]) as Record<string, unknown>
  }
  return JSON.parse(rawBody) as Record<string, unknown>
}

test('scheduleOps solves daily schedule and mutates execution state cleanly', async () => {
  await withTempDir(async (dir) => {
    const filePath = path.join(dir, 'sched-state.json')
    const baseState = {
      'to-live-anchors': JSON.stringify({
        state: {
          anchors: [{ id: 'a-wake', name: 'Wake' }],
          slots: [{ id: 's-day', name: 'Daytime', startAnchorId: 'a-wake', endAnchorId: 'a-sleep' }],
          templates: [
            {
              id: 'tpl-1',
              name: 'Default',
              entries: [{ anchorId: 'a-wake', spikeTime: 420, slotId: 's-day' }],
            },
          ],
        },
        version: 2,
      }),
      'to-live-tasks': JSON.stringify({
        state: {
          tasks: [
            {
              id: 't-read',
              title: 'Morning Reading',
              durationMinutes: 30,
              knobs: { weight: 100, priority: 100 },
            },
          ],
        },
        version: 4,
      }),
      'to-live-blocks': JSON.stringify({
        state: {
          blocks: [{ id: 'b-am', name: 'Morning Block', entries: [{ taskId: 't-read', order: 0 }] }],
        },
        version: 2,
      }),
      'to-live-routines': JSON.stringify({
        state: {
          routines: [
            {
              id: 'r-core',
              name: 'Daily Core',
              enabled: true,
              blockConfigs: [{ blockId: 'b-am', anchorId: 'a-wake' }],
            },
          ],
        },
        version: 2,
      }),
      'to-live-planner': JSON.stringify({
        state: {
          dayPlans: [
            {
              id: 'dp-1',
              name: 'Standard',
              routineIds: ['r-core'],
              anchorTemplateId: 'tpl-1',
              wakeTime: 420,
              sleepTime: 1380,
            },
          ],
          weekPlan: {
            days: { 0: 'dp-1', 1: 'dp-1', 2: 'dp-1', 3: 'dp-1', 4: 'dp-1', 5: 'dp-1', 6: 'dp-1' },
          },
          calendarEvents: [],
          eventTemplates: [],
        },
        version: 2,
      }),
      'to-live-recovery': JSON.stringify({
        state: {
          plans: [
            {
              id: 'rec-1',
              name: 'Low Energy',
              triggered: false,
              rules: [{ type: 'scale-duration', factor: 0.5 }],
            },
          ],
        },
        version: 2,
      }),
    }
    await fs.writeFile(filePath, JSON.stringify(baseState), 'utf8')

    const cfg: StateBackendConfig = { stateFile: filePath }
    const env = await loadStateEnvelope(cfg)
    const slices = extractDomainSlices(env)

    const initial = getSchedule(slices, {
      date: '2026-12-12',
      timeMinutes: '07:00',
      timezone: 'UTC',
    })
    assert.equal(initial.days.length, 1)
    assert.equal(initial.referenceTimeMinutes, 420)
    assert.ok(initial.days[0].items.some((item) => item.title === 'Morning Reading'))

    const tomorrowPreview = getSchedule(slices, {
      dayOffset: 1,
      date: '2026-12-12',
      timezone: 'UTC',
    })
    assert.equal(tomorrowPreview.referenceTimeMinutes, null)
    assert.equal(tomorrowPreview.referenceTimeFormatted, null)
    assert.equal(tomorrowPreview.days[0].dayOffset, 1)
    assert.ok(tomorrowPreview.days[0].items.some((item) => item.title === 'Morning Reading'))

    const overview = listScheduleOverview(slices)
    assert.equal(overview.dayPlans.length, 1)
    assert.equal(overview.recoveryPlans.length, 1)

    const addedAdhoc = addAdhocTask(slices, {
      title: 'Quick Call',
      startTime: '10:30',
      durationMinutes: 15,
      dayOffset: 0,
    })
    updateAdhocTask(slices, { adhocId: addedAdhoc.adhocTask.id, durationMinutes: 20 })

    const afterAdhoc = getSchedule(slices, {
      date: '2026-12-12',
      timeMinutes: '07:00',
      timezone: 'UTC',
    })
    assert.ok(afterAdhoc.days[0].items.some((i) => i.title === 'Quick Call' && i.durationMinutes === 20))

    removeAdhocTask(slices, { adhocId: addedAdhoc.adhocTask.id })
    assert.equal(slices.scheduler.state.adhocTasks.length, 0)

    const fromTpl = createAdhocFromTask(slices, {
      taskTitle: 'Morning Reading',
      startTime: '14:00',
      dayOffset: 1,
    })
    assert.equal(fromTpl.sourceKind, 'task-template')
    assert.equal(fromTpl.adhocTask.title, 'Morning Reading')
    assert.equal(fromTpl.adhocTask.durationMinutes, 30)
    assert.equal(fromTpl.adhocTask.day, 1)

    const scheduledTarget = afterAdhoc.days[0].items.find((i) => i.title === 'Morning Reading')
    assert.ok(scheduledTarget)
    const clonedFromSched = createAdhocFromTask(slices, {
      instanceKey: scheduledTarget.instanceKey,
      startTime: '16:00',
    })
    assert.equal(clonedFromSched.sourceKind, 'scheduled-item')
    assert.equal(clonedFromSched.adhocTask.title, 'Morning Reading (ad-hoc)')
    assert.equal(clonedFromSched.adhocTask.startTime, 960)

    removeAdhocTask(slices, { adhocId: fromTpl.adhocTask.id })
    removeAdhocTask(slices, { adhocId: clonedFromSched.adhocTask.id })

    const confirmed = confirmAnchor(slices, { anchorName: 'Wake', actualTime: '7:30 AM', dayOffset: 0 })
    assert.equal(confirmed.actualTimeMinutes, 450)

    const doneRes = markTaskDone(slices, {
      taskTitle: 'Morning Reading',
      doneAtTime: '08:00',
      dayOffset: 0,
      timezone: 'UTC',
    })
    const todayUtc = new Date().toISOString().slice(0, 10)
    assert.ok(doneRes.markedDone.completionKey.includes(`:${todayUtc}`))
    unmarkTaskDone(slices, { instanceKey: doneRes.markedDone.instanceKey })
    assert.equal(slices.scheduler.state.doneTasks.length, 0)

    skipOrUnskipTask(slices, { taskId: 't-read' })
    assert.ok(slices.scheduler.state.skippedTaskIds.includes('t-read'))
    skipOrUnskipTask(slices, { taskId: 't-read', unskip: true })
    assert.equal(slices.scheduler.state.skippedTaskIds.length, 0)

    const trig = triggerOrResolveRecovery(slices, { planName: 'Low Energy', timezone: 'UTC' })
    assert.equal(trig.triggered, true)
    const resRec = triggerOrResolveRecovery(slices, { planId: 'rec-1', resolve: true, timezone: 'UTC' })
    assert.equal(resRec.triggered, false)

    const committed = commitTask(slices, {
      taskTitle: 'Morning Reading',
      atTime: '08:15',
      timezone: 'UTC',
    })
    assert.equal(committed.lastCommitTime, 495)

    const pinnedRecalc = goToPin(slices, { dayOffset: 0, timezone: 'UTC' })
    assert.equal(pinnedRecalc.pinnedAtMinutes, 495)
    assert.equal(slices.scheduler.state.debugTimeOverride, 495)
    assert.equal(slices.scheduler.state.lastDoneAt[0], 495)

    const recalcAtTime = recalculateSchedule(slices, {
      timeMinutes: '09:00',
      dayOffset: 0,
      timezone: 'UTC',
    })
    assert.equal(recalcAtTime.recalculatedFromMinutes, 540)
    assert.equal(slices.scheduler.state.debugTimeOverride, 540)
    assert.equal(slices.scheduler.state.lastDoneAt[0], 540)

    const recalcNow = recalculateSchedule(slices, { dayOffset: 0, timezone: 'UTC' })
    assert.equal(recalcNow.debugTimeOverride, null)

    uncommitTask(slices, {})
    assert.equal(Object.keys(slices.scheduler.state.committedTasks).length, 0)

    // lastCommitTime remains available for go_to_pin even after uncommit
    const pinAfterUncommit = goToPin(slices, { dayOffset: 0, timezone: 'UTC' })
    assert.equal(pinAfterUncommit.pinnedAtMinutes, 495)

    persistDomainSlices(env, slices)
    const saved = await saveStateEnvelope(env, 'scheduleOps test', cfg)
    assert.ok(saved.version >= 1)
  })
})

test('Kitchen MCP tools handle non-linear scaling, Auto-Stretch walls, dateOverrides, cook deductions & shopping restock', async () => {
  await withTempDir(async (dir) => {
    const filePath = path.join(dir, 'kitchen-state.json')
    await fs.writeFile(filePath, JSON.stringify({}), 'utf8')

    const prevStateFile = process.env.TO_LIVE_STATE_FILE
    process.env.TO_LIVE_STATE_FILE = filePath

    const server = createToLiveMcpServer()
    const client = new Client({ name: 'kitchen-test-client', version: '1.0.0' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()

    const callKitchen = async (name: string, args: Record<string, unknown> = {}) => {
      const res = await client.callTool({ name, arguments: args })
      assert.equal(res.isError, undefined, `Expected ${name} to succeed, got: ${JSON.stringify(res)}`)
      return JSON.parse((res.content as { text: string }[])[0].text)
    }

    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

      // 1. Add custom eating slot
      const slotRes = await callKitchen('manage_eating_slots', {
        action: 'upsert',
        slotId: 'post_workout',
        name: 'Post-Workout',
        scheduledTime: '10:30',
        icon: '💪',
      })
      assert.ok(slotRes.eatingSlots.some((s: { id: string }) => s.id === 'post_workout'))

      // 2. Add ingredients: Protein (linear default) & Spices (sublinear power=0.65 default)
      const chickenRes = await callKitchen('upsert_ingredient', {
        name: 'Chicken Breast',
        category: 'Protein',
        unit: 'g',
        stockQuantity: 500,
      })
      const spiceRes = await callKitchen('upsert_ingredient', {
        name: 'Garam Masala',
        category: 'Spices',
        unit: 'g',
        stockQuantity: 200,
      })
      const chickenId = chickenRes.ingredient.id as string
      const spiceId = spiceRes.ingredient.id as string

      // 3. Create recipe with 1-person normal & min quantities
      const recipeRes = await callKitchen('upsert_recipe', {
        title: 'Spicy Chicken',
        mealGroup: 'lunch',
        ingredients: [
          { ingredientId: chickenId, quantity: 200, minQuantity: 150 },
          { ingredientId: spiceId, quantity: 10, minQuantity: 6 },
        ],
      })
      const recipeId = recipeRes.recipe.id as string

      // 4. Plan recurring Monday (1p) & Tuesday (2p), plus one-off date override on 2026-06-08 (3p)
      await callKitchen('set_meal_slot', {
        slotId: 'lunch',
        dayIndex: 0, // Monday
        action: 'replace',
        recipeIds: [recipeId],
        peopleCount: 1,
      })
      await callKitchen('set_meal_slot', {
        slotId: 'lunch',
        dayIndex: 1, // Tuesday
        action: 'replace',
        recipeIds: [recipeId],
        peopleCount: 2,
      })
      await callKitchen('set_meal_slot', {
        slotId: 'lunch',
        date: '2026-06-08',
        action: 'replace',
        recipeIds: [recipeId],
        peopleCount: 3,
      })

      // Verify 2026-06-08 override scales chicken 3x (600g) & Garam Masala sublinearly (round(3^0.65)=2.04 -> 20.4g)
      const overridePlan = await callKitchen('get_menu_plan', {
        date: '2026-06-08',
        daysCount: 1,
        timezone: 'UTC',
      })
      assert.equal(overridePlan.data.days[0].isDateOverride, true)
      const overrideLunch = overridePlan.data.days[0].slots.find((s: { slotId: string }) => s.slotId === 'lunch')
      const scaledChicken = overrideLunch.dishes[0].scaledIngredients.find(
        (i: { ingredientId: string }) => i.ingredientId === chickenId
      )
      const scaledSpice = overrideLunch.dishes[0].scaledIngredients.find(
        (i: { ingredientId: string }) => i.ingredientId === spiceId
      )
      assert.equal(scaledChicken.normalQty, 600)
      assert.equal(scaledSpice.normalQty, 20.4)

      // Recurring Monday weekday template must remain untouched at 1 person
      const templateMon = await callKitchen('get_menu_plan', { dayIndex: 0 })
      const monLunch = templateMon.data.days[0].slots.find((s: { slotId: string }) => s.slotId === 'lunch')
      assert.equal(monLunch.peopleCount, 1)

      // Clear date override so 2026-06-08 falls back to Monday (1p: 200g normal / 150g min)
      await callKitchen('set_meal_slot', {
        date: '2026-06-08',
        action: 'clear_date_override',
      })

      // 5. Auto-Stretch: 500g stock covers Mon(200/150) + Tue(400/300) = 600 normal, 450 min -> tight, ZERO walls!
      const tightOverview = await callKitchen('get_kitchen_overview', {
        baseDate: '2026-06-08',
        horizonDays: 2,
        timezone: 'UTC',
      })
      assert.equal(tightOverview.data.wallWarnings.length, 0)
      assert.ok(tightOverview.data.tightDishesCount >= 1)

      // Lower stock to 400g -> cumulative min over Mon+Tue is 450g > 400g -> Tue hits a Wall!
      await callKitchen('update_pantry_stock', {
        updates: [{ ingredientId: chickenId, stockQuantity: 400 }],
      })
      const wallOverview = await callKitchen('get_kitchen_overview', {
        baseDate: '2026-06-08',
        horizonDays: 2,
        timezone: 'UTC',
      })
      assert.equal(wallOverview.data.wallWarnings.length, 1)
      assert.equal(wallOverview.data.wallWarnings[0].date, '2026-06-09')
      assert.equal(wallOverview.data.wallWarnings[0].shortages[0].shortfallMin, 50)

      // 6. Mark Monday lunch cooked -> deducts 200g (400 -> 200)
      await callKitchen('mark_meal_cooked', {
        slotId: 'lunch',
        date: '2026-06-08',
        timezone: 'UTC',
      })
      const afterCookIngs = await callKitchen('list_ingredients', { search: 'Chicken' })
      assert.equal(afterCookIngs.data[0].stockQuantity, 200)

      // 7. Shopping list 7-day horizon (covers Mon+Tue regardless of today), manual item, check-off + apply purchased
      await callKitchen('manage_shopping_list', { action: 'set_horizon', horizonDays: 7 })
      await callKitchen('manage_shopping_list', {
        action: 'add_manual',
        name: 'Paper Towels',
        quantity: 2,
        unit: 'rolls',
      })
      await callKitchen('manage_shopping_list', {
        action: 'toggle_item',
        ingredientId: chickenId,
        checked: true,
        boughtQty: 500,
      })
      const restockRes = await callKitchen('manage_shopping_list', {
        action: 'apply_purchased',
        timezone: 'UTC',
      })
      assert.equal(restockRes.restocked.length, 1)
      assert.equal(restockRes.restocked[0].addedQty, 500)
      const afterRestockIngs = await callKitchen('list_ingredients', { search: 'Chicken' })
      assert.equal(afterRestockIngs.data[0].stockQuantity, 700)

      const postRestockOverview = await callKitchen('get_kitchen_overview', {
        baseDate: '2026-06-09',
        horizonDays: 1,
        timezone: 'UTC',
      })
      assert.equal(postRestockOverview.data.wallWarnings.length, 0)
    } finally {
      await Promise.all([client.close(), server.close()])
      if (prevStateFile === undefined) {
        delete process.env.TO_LIVE_STATE_FILE
      } else {
        process.env.TO_LIVE_STATE_FILE = prevStateFile
      }
    }
  })
})

test('HTTP MCP server supports OAuth 2.1 + PKCE, /mcp tools, and /api/state optimistic sync', async () => {
  await withTempDir(async (dir) => {
    const filePath = path.join(dir, 'http-state.json')
    await fs.writeFile(
      filePath,
      JSON.stringify({
        'to-live-anchors': JSON.stringify({ state: { anchors: [{ id: 'a-1', name: 'Wake' }], slots: [], templates: [] }, version: 2 }),
        'to-live-settings': JSON.stringify({ state: { githubToken: 'must-stay-private', cloudSyncToken: 'must-stay-private' }, version: 0 }),
      }),
      'utf8'
    )

    const port = await getFreePort()
    const publicUrl = `http://127.0.0.1:${port}`
    const authSecret = crypto.randomBytes(32).toString('hex')
    const passcode = 'test-passcode-123'
    const syncToken = 'test-sync-token-456'

    const app = createToLiveHttpApp({
      host: '127.0.0.1',
      port,
      publicUrl,
      authSecret,
      passcode,
      syncToken,
      allowedOrigins: ['https://projg13.github.io'],
      backendConfig: { stateFile: filePath },
    })

    const server = http.createServer(app)
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))

    try {
      // 1. Health check
      const healthRes = await fetch(`${publicUrl}/health`)
      assert.equal(healthRes.status, 200)
      assert.deepEqual(await healthRes.json(), { ok: true })

      // 2. OAuth discovery metadata
      const asMetaRes = await fetch(`${publicUrl}/.well-known/oauth-authorization-server`)
      assert.equal(asMetaRes.status, 200)
      const asMeta = (await asMetaRes.json()) as Record<string, unknown>
      assert.equal(asMeta.authorization_endpoint, `${publicUrl}/authorize`)
      assert.equal(asMeta.token_endpoint, `${publicUrl}/token`)
      assert.equal(asMeta.registration_endpoint, `${publicUrl}/register`)

      const prMetaRes = await fetch(`${publicUrl}/.well-known/oauth-protected-resource/mcp`)
      assert.equal(prMetaRes.status, 200)
      const prMeta = (await prMetaRes.json()) as Record<string, unknown>
      assert.equal(prMeta.resource, `${publicUrl}/mcp`)

      // 3. Unauthorized /mcp rejects with 401
      const unauthMcp = await fetch(`${publicUrl}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      })
      assert.equal(unauthMcp.status, 401)
      assert.ok(unauthMcp.headers.get('www-authenticate')?.includes('Bearer'))

      // 4. RFC 7591 Dynamic Client Registration
      const regRes = await fetch(`${publicUrl}/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Gemini Custom App Test',
          redirect_uris: ['https://gemini.google.com/oauth/callback'],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'client_secret_post',
        }),
      })
      assert.equal(regRes.status, 201)
      const reg = (await regRes.json()) as { client_id: string; client_secret: string }
      assert.ok(reg.client_id.startsWith('c1.'))
      assert.ok(reg.client_secret)

      // 5. PKCE Authorization + Consent approval
      const codeVerifier = crypto.randomBytes(32).toString('base64url')
      const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url')
      const authUrl = new URL(`${publicUrl}/authorize`)
      authUrl.searchParams.set('client_id', reg.client_id)
      authUrl.searchParams.set('redirect_uri', 'https://gemini.google.com/oauth/callback')
      authUrl.searchParams.set('response_type', 'code')
      authUrl.searchParams.set('code_challenge', codeChallenge)
      authUrl.searchParams.set('code_challenge_method', 'S256')
      authUrl.searchParams.set('scope', 'to-live:rw')
      authUrl.searchParams.set('state', 'xyz-state')
      authUrl.searchParams.set('resource', `${publicUrl}/mcp`)

      const authPageRes = await fetch(authUrl)
      assert.equal(authPageRes.status, 200)
      const cspHeader = authPageRes.headers.get('content-security-policy') ?? ''
      assert.ok(
        !cspHeader.includes("form-action 'self';"),
        `Expected CSP not to restrict form-action redirects, got: ${cspHeader}`
      )
      const authHtml = await authPageRes.text()
      const match = /name="pendingAuth"\s+value="([^"]+)"/.exec(authHtml)
      assert.ok(match?.[1], 'Expected hidden pendingAuth token on consent page')
      const pendingAuth = match[1]

      // Wrong passcode -> 401
      const wrongApproveRes = await fetch(`${publicUrl}/authorize/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ pendingAuth, passcode: 'wrong-pass' }),
        redirect: 'manual',
      })
      assert.equal(wrongApproveRes.status, 401)

      // Correct passcode with accidental leading/trailing whitespace -> 302 with code
      const approveRes = await fetch(`${publicUrl}/authorize/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ pendingAuth, passcode: ` ${passcode} ` }),
        redirect: 'manual',
      })
      assert.equal(approveRes.status, 302)
      const location = approveRes.headers.get('location')
      assert.ok(location)
      const callbackUrl = new URL(location)
      assert.equal(callbackUrl.searchParams.get('state'), 'xyz-state')
      const authCode = callbackUrl.searchParams.get('code')
      assert.ok(authCode)

      // 6. Exchange code for OAuth Bearer token
      const tokenRes = await fetch(`${publicUrl}/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: authCode,
          redirect_uri: 'https://gemini.google.com/oauth/callback',
          client_id: reg.client_id,
          client_secret: reg.client_secret,
          code_verifier: codeVerifier,
          resource: `${publicUrl}/mcp`,
        }),
      })
      assert.equal(tokenRes.status, 200)
      const tokenBody = (await tokenRes.json()) as { access_token: string; token_type: string }
      assert.equal(tokenBody.token_type, 'Bearer')
      assert.ok(tokenBody.access_token.startsWith('at1.'))

      // 7. Call /mcp with Bearer token
      const listToolsRes = await fetch(`${publicUrl}/mcp`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenBody.access_token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      })
      assert.equal(listToolsRes.status, 200)
      const listJson = parseMcpJsonResponse(
        await listToolsRes.text(),
        listToolsRes.headers.get('content-type')
      ) as { result: { tools: Array<{ name: string }> } }
      assert.equal(listJson.result.tools.length, 85)

      const createTaskRes = await fetch(`${publicUrl}/mcp`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenBody.access_token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'create_task', arguments: { title: 'Remote Task', durationMinutes: 25 } },
        }),
      })
      assert.equal(createTaskRes.status, 200)
      const createTaskJson = parseMcpJsonResponse(
        await createTaskRes.text(),
        createTaskRes.headers.get('content-type')
      ) as { result: { content: Array<{ text: string }> } }
      assert.match(createTaskJson.result.content[0].text, /Remote Task/)
      assert.match(createTaskJson.result.content[0].text, /syncedToCloud/)

      // 8. /api/state/version, /api/state CORS, auth, privacy, and optimistic concurrency
      const versionUnauth = await fetch(`${publicUrl}/api/state/version`)
      assert.equal(versionUnauth.status, 401)

      const versionAllowed = await fetch(`${publicUrl}/api/state/version`, {
        headers: {
          Authorization: `Bearer ${syncToken}`,
          Origin: 'https://projg13.github.io',
        },
      })
      assert.equal(versionAllowed.status, 200)
      assert.equal(versionAllowed.headers.get('access-control-allow-origin'), 'https://projg13.github.io')
      const verJson = (await versionAllowed.json()) as { version: number; updatedAt: string }
      assert.equal(verJson.version, 2)

      const stateGetAllowed = await fetch(`${publicUrl}/api/state`, {
        headers: {
          Authorization: `Bearer ${syncToken}`,
          Origin: 'https://projg13.github.io',
        },
      })
      assert.equal(stateGetAllowed.status, 200)
      assert.equal(stateGetAllowed.headers.get('access-control-allow-origin'), 'https://projg13.github.io')
      const remoteState = (await stateGetAllowed.json()) as {
        version: number
        stores: Record<string, string>
      }
      assert.equal(remoteState.version, 2)
      assert.equal('to-live-settings' in remoteState.stores, false)
      assert.match(remoteState.stores['to-live-tasks'], /Remote Task/)

      const stateGetDisallowedOrigin = await fetch(`${publicUrl}/api/state`, {
        headers: {
          Authorization: `Bearer ${syncToken}`,
          Origin: 'https://evil.example',
        },
      })
      assert.equal(stateGetDisallowedOrigin.headers.get('access-control-allow-origin'), null)

      // Stale baseVersion triggers 409 Conflict
      const conflictPut = await fetch(`${publicUrl}/api/state`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${syncToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          baseVersion: 1,
          stores: { 'to-live-tasks': JSON.stringify({ state: { tasks: [] }, version: 4 }) },
        }),
      })
      assert.equal(conflictPut.status, 409)

      // Matching baseVersion updates cleanly and never overwrites settings
      const okPut = await fetch(`${publicUrl}/api/state`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${syncToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          baseVersion: 2,
          stores: {
            'to-live-tasks': remoteState.stores['to-live-tasks'],
            'to-live-settings': JSON.stringify({ state: { githubToken: 'hijacked' } }),
          },
        }),
      })
      assert.equal(okPut.status, 200)
      const versionAfterPut = await fetch(`${publicUrl}/api/state/version`, {
        headers: { Authorization: `Bearer ${syncToken}` },
      })
      const verAfterJson = (await versionAfterPut.json()) as { version: number }
      assert.equal(verAfterJson.version, 3)

      const persistedAfterSync = JSON.parse(await fs.readFile(filePath, 'utf8')) as Record<
        string,
        string
      >
      assert.match(persistedAfterSync['to-live-settings'], /must-stay-private/)
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
    }
  })
})

test('MCP tools cover anchors/slots/templates, events, day/week plans, obligations, recovery CRUD, rot track, scheduler extras, parentId cascades, and kitchen pre-prep/templates', async () => {
  await withTempDir(async (dir) => {
    const filePath = path.join(dir, 'full-domain-state.json')
    await fs.writeFile(
      filePath,
      JSON.stringify({
        'to-live-settings': JSON.stringify({ state: { githubToken: 'keep-private' } }),
      }),
      'utf8'
    )

    const prevStateFile = process.env.TO_LIVE_STATE_FILE
    process.env.TO_LIVE_STATE_FILE = filePath

    const server = createToLiveMcpServer()
    const client = new Client({ name: 'full-domain-test-client', version: '1.0.0' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()

    const callTool = async (name: string, args: Record<string, unknown> = {}) => {
      const res = await client.callTool({ name, arguments: args })
      assert.equal(res.isError, undefined, `Expected ${name} to succeed, got: ${JSON.stringify(res)}`)
      return JSON.parse((res.content as { text: string }[])[0].text)
    }

    const callToolErr = async (name: string, args: Record<string, unknown> = {}) => {
      const res = await client.callTool({ name, arguments: args })
      assert.equal(res.isError, true, `Expected ${name} to fail, got: ${JSON.stringify(res)}`)
    }

    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

      // 1. Anchors, slots & templates
      const wake = await callTool('manage_anchor', { action: 'upsert', name: 'Wake' })
      const workEnd = await callTool('manage_anchor', { action: 'upsert', name: 'Work End' })
      const morningSlot = await callTool('manage_slot', { action: 'upsert', name: 'Morning' })
      const tpl = await callTool('manage_anchor_template', {
        action: 'upsert',
        name: 'Standard',
        entries: [
          { anchorId: wake.anchor.id, spikeTime: '07:00', slotId: morningSlot.slot.id },
          { anchorId: workEnd.anchor.id, spikeTime: '18:00', slotId: morningSlot.slot.id },
        ],
      })
      assert.equal(tpl.template.entries.length, 2)
      assert.equal(tpl.template.entries[0].spikeTime, 420)

      // 2. Tasks with parentId & cycle check, blocks & routines
      const parentTask = await callTool('create_task', {
        title: 'Pack Bag',
        durationMinutes: 20,
        weight: 200,
      })
      const childTask = await callTool('create_task', {
        title: 'Flight Check-in',
        durationMinutes: 15,
        weight: 300,
        parentId: parentTask.task.id,
      })
      assert.equal(childTask.task.parentId, parentTask.task.id)
      await callToolErr('update_task', {
        taskId: parentTask.task.id,
        parentId: childTask.task.id,
      })

      const block = await callTool('create_block', {
        name: 'Travel Block',
        entries: [{ taskId: parentTask.task.id, order: 0 }],
      })
      const routine = await callTool('create_routine', {
        name: 'Morning Routine',
        baseWeight: 100,
        blockConfigs: [{ blockId: block.block.id, anchorId: wake.anchor.id }],
        enabled: true,
      })

      // 3. Day Plans & Week Plan
      const dayPlan = await callTool('manage_day_plan', {
        action: 'upsert',
        name: 'Workday',
        templateId: tpl.template.id,
        routineIds: [routine.routine.id],
      })
      const holidayPlan = await callTool('manage_day_plan', {
        action: 'upsert',
        name: 'Trip Day',
        templateId: tpl.template.id,
        routineIds: [],
      })
      await callTool('set_week_plan', {
        days: { '1': dayPlan.dayPlan.id, '2': dayPlan.dayPlan.id },
      })
      const listedPlans = await callTool('manage_day_plan', { action: 'list' })
      assert.equal(listedPlans.data.dayPlans.length, 2)
      assert.equal(listedPlans.data.weekPlan['1'].dayPlanId, dayPlan.dayPlan.id)

      // 4. Event Templates & Calendar Events (multi-day + dayPlanOverrides)
      const evTpl = await callTool('manage_event_template', {
        action: 'upsert',
        name: 'Conference',
        suspendRegular: true,
        weightOffset: 50,
        taskIds: [childTask.task.id],
        dayPlanOverride: holidayPlan.dayPlan.id,
      })
      const event = await callTool('create_event', {
        name: 'Chennai Summit',
        date: '2026-12-28',
        endDate: '2026-12-30',
        templateId: evTpl.eventTemplate.id,
        dayPlanOverrides: { '2026-12-29': dayPlan.dayPlan.id },
      })
      assert.equal(event.event.suspendRegular, true)
      assert.equal(event.event.taskIds.length, 1)
      await callTool('update_event', {
        eventId: event.event.id,
        weightOffset: null,
        endDate: '2026-12-29',
      })
      const eventsList = await callTool('list_events', {
        fromDate: '2026-12-28',
        toDate: '2026-12-31',
      })
      assert.equal(eventsList.data.events.length, 1)
      assert.equal(eventsList.data.events[0].weightOffset, undefined)
      assert.equal(eventsList.data.eventTemplates.length, 1)

      // Invalid calendar date rejected
      await callToolErr('create_event', { name: 'Bad Date', date: '2026-02-30' })

      // 5. Obligations CRUD + resolved deadline + bracket + clear_obligation_done
      const ob = await callTool('create_obligation', {
        name: 'Pay Rent',
        tasks: [{ taskId: parentTask.task.id, order: 0 }],
        blockIds: [block.block.id],
        recurrence: 'monthly',
        monthlyType: 'specific-day',
        recurrenceDayOfMonth: 5,
        weightBrackets: [
          { maxDaysRemaining: 3, timeCurve: [{ time: 540, value: 900 }, { time: 1200, value: 1200 }] },
          { maxDaysRemaining: 30, timeCurve: [{ time: 540, value: 200 }, { time: 1200, value: 300 }] },
        ],
        enabled: true,
      })
      await callTool('update_obligation', {
        obligationId: ob.obligation.id,
        enabled: false,
      })
      await callTool('update_obligation', {
        obligationId: ob.obligation.id,
        enabled: true,
      })
      const obs = await callTool('list_obligations', { date: '2026-12-03', enabledOnly: true })
      assert.equal(obs.data.obligations.length, 1)
      assert.equal(obs.data.obligations[0].resolvedDeadline, '2026-12-05')
      assert.equal(obs.data.obligations[0].daysRemaining, 2)
      assert.equal(obs.data.obligations[0].activeBracket.maxDaysRemaining, 3)
      await callTool('clear_obligation_done', { obligationId: ob.obligation.id })

      // 6. Recovery Plans CRUD + clear_recovery_done
      const rec = await callTool('create_recovery_plan', {
        name: 'Big Laundry',
        taskIds: [parentTask.task.id],
        blockIds: [block.block.id],
        triggerType: 'auto',
        autoCondition: { taskId: parentTask.task.id, consecutiveMisses: 2 },
        baseTimeCurve: [{ time: 600, value: 300 }, { time: 1200, value: 600 }],
        growthRate: 0.5,
        saturationLimit: 1200,
        triggered: true,
        triggeredAt: '2026-12-25',
      })
      await callTool('update_recovery_plan', {
        planId: rec.recoveryPlan.id,
        growthRate: 0.75,
      })
      const recs = await callTool('list_recovery_plans', { triggeredOnly: true })
      assert.equal(recs.data.recoveryPlans.length, 1)
      assert.equal(recs.data.recoveryPlans[0].growthRate, 0.75)
      await callTool('clear_recovery_done', { planId: rec.recoveryPlan.id })

      // 7. Rot Track CRUD
      const rot = await callTool('manage_rot_entry', {
        action: 'add',
        date: '2026-12-24',
        startTime: '14:00',
        endTime: '17:00',
        suspendedTaskIds: [parentTask.task.id],
        note: 'Afternoon crash',
      })
      await callTool('manage_rot_entry', {
        action: 'update',
        entryId: rot.entry.id,
        note: 'Updated note',
      })
      const rotList = await callTool('list_rot_entries', { fromDate: '2026-12-01' })
      assert.equal(rotList.data.count, 1)
      assert.equal(rotList.data.entries[0].note, 'Updated note')
      assert.equal(rotList.data.entries[0].suspendedTaskTitles[0].title, 'Pack Bag')

      // 8. Scheduler extras: debug date override, confirm/unconfirm anchor, set_weight_offset, reset guard
      await callTool('set_debug_date_override', { date: '2026-12-28' })
      const overview = await callTool('list_schedule_overview')
      assert.equal(overview.data.debugDateOverride, '2026-12-28')
      assert.equal(overview.data.eventTemplates.length, 1)
      assert.equal(overview.data.rotEntries.length, 1)

      await callTool('confirm_anchor', { anchorId: wake.anchor.id, actualTime: '08:00' })
      const unconf = await callTool('unconfirm_anchor', { anchorId: wake.anchor.id, dayOffset: 0 })
      assert.equal(unconf.removed, 1)

      const sched = await callTool('get_schedule', { dayOffset: 0, date: '2026-12-28' })
      const evItem = sched.data.days[0].items.find((i: { taskId: string }) => i.taskId === childTask.task.id)
      assert.ok(evItem, 'Event task should appear on event day 2026-12-28')
      const wSet = await callTool('set_weight_offset', { instanceKey: evItem.instanceKey, offset: 40 })
      assert.equal(wSet.weightOffset, 40)
      const wClr = await callTool('set_weight_offset', { instanceKey: evItem.instanceKey, offset: 0 })
      assert.equal(wClr.cleared, true)

      await callToolErr('reset_schedule', { confirm: false })
      await callTool('reset_schedule', { confirm: true })
      await callTool('set_debug_date_override', { date: null })

      // 9. Kitchen pre-prep & day menu templates
      const pp = await callTool('manage_pre_prep', {
        action: 'upsert',
        name: 'Chopped Onions',
        unit: 'g',
        stockQuantity: 250,
        shelfLifeDays: 3,
      })
      const recipe = await callTool('upsert_recipe', {
        title: 'Quick Curry',
        mealGroup: 'dinner',
        prePrepItems: [{ prePrepId: pp.prePrepItem.id, quantity: 50 }],
      })
      await callTool('set_meal_slot', {
        slotId: 'dinner',
        dayIndex: 0,
        recipeIds: [recipe.recipe.id],
      })
      const savedTpl = await callTool('manage_day_menu_templates', {
        action: 'save_from_day',
        dayIndex: 0,
        name: 'Curry Monday',
      })
      await callTool('manage_day_menu_templates', {
        action: 'apply_to_day',
        dayIndex: 2,
        templateId: savedTpl.template.id,
      })
      const wedMenu = await callTool('get_menu_plan', { dayIndex: 2, daysCount: 1 })
      assert.equal(
        wedMenu.data.days[0].slots.find((s: { slotId: string }) => s.slotId === 'dinner').dishes[0].recipeId,
        recipe.recipe.id
      )
      await callTool('manage_pre_prep', { action: 'delete', prePrepId: pp.prePrepItem.id })
      const recipesAfterPp = await callTool('list_recipes')
      assert.equal(recipesAfterPp.data[0].prePrepItems.length, 0)
      await callTool('manage_day_menu_templates', {
        action: 'delete',
        templateId: savedTpl.template.id,
      })

      // 10. Cascade deletes across obligations, recovery, events, rot, and templates
      await callTool('delete_block', { blockId: block.block.id })
      const obAfterBlk = await callTool('list_obligations')
      assert.equal(obAfterBlk.data.obligations[0].blockIds, undefined)

      await callTool('delete_task', { taskId: parentTask.task.id })
      const recAfterTask = await callTool('list_recovery_plans')
      assert.equal(recAfterTask.data.recoveryPlans[0].taskIds.length, 0)
      assert.equal(recAfterTask.data.recoveryPlans[0].autoCondition, undefined)
      const rotAfterTask = await callTool('list_rot_entries')
      assert.equal(rotAfterTask.data.entries[0].suspendedTaskIds.length, 0)

      await callTool('delete_obligation', { obligationId: ob.obligation.id })
      await callTool('delete_recovery_plan', { planId: rec.recoveryPlan.id })
      await callTool('delete_event', { eventId: event.event.id })
      await callTool('manage_event_template', { action: 'delete', templateId: evTpl.eventTemplate.id })
      await callTool('manage_rot_entry', { action: 'delete', entryId: rot.entry.id })
      await callTool('manage_day_plan', { action: 'delete', dayPlanId: dayPlan.dayPlan.id })
      await callTool('manage_day_plan', { action: 'delete', dayPlanId: holidayPlan.dayPlan.id })
      await callTool('manage_anchor_template', { action: 'delete', templateId: tpl.template.id })
      await callTool('manage_slot', { action: 'delete', slotId: morningSlot.slot.id })
      await callTool('manage_anchor', { action: 'delete', anchorId: wake.anchor.id })
      await callTool('manage_anchor', { action: 'delete', anchorId: workEnd.anchor.id })

      // Settings remain untouched
      const finalRaw = JSON.parse(await fs.readFile(filePath, 'utf8')) as Record<string, string>
      assert.match(finalRaw['to-live-settings'], /keep-private/)
    } finally {
      await Promise.all([client.close(), server.close()])
      if (prevStateFile === undefined) delete process.env.TO_LIVE_STATE_FILE
      else process.env.TO_LIVE_STATE_FILE = prevStateFile
    }
  })
})

test('MCP routine & anchor tools communicate resolved slot timings, support string times and slotWeightPatch', async () => {
  await withTempDir(async (dir) => {
    const filePath = path.join(dir, 'routine-timings-state.json')
    await fs.writeFile(filePath, JSON.stringify({}), 'utf8')

    const prevStateFile = process.env.TO_LIVE_STATE_FILE
    process.env.TO_LIVE_STATE_FILE = filePath

    const server = createToLiveMcpServer()
    const client = new Client({ name: 'routine-timings-client', version: '1.0.0' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()

    const callTool = async (name: string, args: Record<string, unknown> = {}) => {
      const res = await client.callTool({ name, arguments: args })
      assert.equal(res.isError, undefined, `Expected ${name} to succeed, got: ${JSON.stringify(res)}`)
      return JSON.parse((res.content as { text: string }[])[0].text)
    }

    const callToolErr = async (name: string, args: Record<string, unknown> = {}) => {
      const res = await client.callTool({ name, arguments: args })
      assert.equal(res.isError, true, `Expected ${name} to fail, got: ${JSON.stringify(res)}`)
      return (res.content as { text: string }[])[0].text
    }

    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

      const wake = await callTool('manage_anchor', { action: 'upsert', name: 'Wake' })
      const workStart = await callTool('manage_anchor', { action: 'upsert', name: 'Work Start' })
      const morningSlot = await callTool('manage_slot', { action: 'upsert', name: 'Morning' })
      const workSlot = await callTool('manage_slot', { action: 'upsert', name: 'Work Hours' })

      const tpl = await callTool('manage_anchor_template', {
        action: 'upsert',
        name: 'Weekday',
        entries: [
          { anchorId: wake.anchor.id, spikeTime: '07:00', slotId: morningSlot.slot.id },
          { anchorId: workStart.anchor.id, spikeTime: '09:00', slotId: workSlot.slot.id },
        ],
      })

      const refs = await callTool('list_anchors_and_slots')
      assert.equal(refs.data.templates[0].entries[0].anchorName, 'Wake')
      assert.equal(refs.data.templates[0].entries[0].slotName, 'Morning')
      assert.equal(refs.data.templates[0].entries[0].spikeTimeFormatted, '7:00 AM')
      assert.equal(refs.data.templates[0].entries[0].endTimeFormatted, '9:00 AM')
      assert.equal(refs.data.templates[0].entries[0].durationMinutes, 120)

      const task = await callTool('create_task', { title: 'Journal', durationMinutes: 20, weight: 80 })
      const blk = await callTool('create_block', {
        name: 'Morning Block',
        entries: [{ taskId: task.task.id, order: 0 }],
      })
      const routine = await callTool('create_routine', {
        name: 'Daily Morning',
        baseWeight: 100,
        blockConfigs: [{ blockId: blk.block.id, anchorId: wake.anchor.id }],
        enabled: true,
      })
      const dayPlan = await callTool('manage_day_plan', {
        action: 'upsert',
        name: 'Work Day',
        templateId: tpl.template.id,
        routineIds: [routine.routine.id],
      })
      await callTool('set_week_plan', { dayOfWeek: 1, dayPlanId: dayPlan.dayPlan.id })

      // Reject unknown slotId with helpful list of available slots
      const badSlotErr = await callToolErr('set_routine_task_config', {
        routineId: routine.routine.id,
        taskId: task.task.id,
        slotWeights: { 's-missing': [{ offsetMinutes: 0, value: 100 }] },
      })
      assert.match(badSlotErr, /Morning/)

      // String times + piecewise window + slotWeightPatch merging without clobbering
      await callTool('set_routine_task_config', {
        routineId: routine.routine.id,
        taskId: task.task.id,
        relativeWeight: 15,
        idealTime: '07:15',
        idealEndTime: '8:45 AM',
        expiresAfterMinutes: 60,
        slotWeights: {
          [morningSlot.slot.id]: [
            { offsetMinutes: 0, value: 100 },
            { offsetMinutes: 90, value: 0 },
          ],
        },
        fallbackWeight: 10,
      })
      await callTool('set_routine_task_config', {
        routineId: routine.routine.id,
        taskId: task.task.id,
        slotWeightPatch: {
          slotName: 'Work Hours',
          points: [{ offsetMinutes: 30, value: 50 }],
        },
      })

      const fetched = await callTool('get_routine', { routineId: routine.routine.id })
      const r = fetched.data
      assert.equal(r.usedInDayPlans[0].weekdays[0], 'Monday')
      assert.equal(r.blockConfigs[0].anchorSchedules[0].startFormatted, '7:00 AM')
      assert.equal(r.blockConfigs[0].anchorSchedules[0].endFormatted, '9:00 AM')
      assert.equal(r.blockConfigs[0].anchorSchedules[0].usedByThisRoutine, true)

      const tView = r.orderedTasks[0]
      assert.equal(tView.idealTime, 435)
      assert.equal(tView.idealTimeFormatted, '7:15 AM')
      assert.equal(tView.idealEndTime, 525)
      assert.equal(tView.idealEndTimeFormatted, '8:45 AM')
      assert.equal(tView.effectiveBaseWeight, 115)
      assert.equal(tView.expiryByTemplate[0].expiryFormatted, '8:15 AM')
      assert.equal(tView.slotWeightsResolved.length, 2)
      const morningCurve = tView.slotWeightsResolved.find(
        (s: { slotId: string }) => s.slotId === morningSlot.slot.id
      )
      assert.equal(morningCurve.mode, 'piecewise_window')
      assert.equal(morningCurve.effectiveFallbackWeight, 25)
      assert.equal(morningCurve.points[0].effectiveValue, 115)
      assert.equal(morningCurve.points[0].resolvedByTemplate[0].timeFormatted, '7:00 AM')
      assert.equal(morningCurve.points[1].resolvedByTemplate[0].timeFormatted, '8:30 AM')
      assert.match(morningCurve.summary, /7:00 AM–8:30 AM/)
      const workCurve = tView.slotWeightsResolved.find(
        (s: { slotId: string }) => s.slotId === workSlot.slot.id
      )
      assert.equal(workCurve.mode, 'flat_slab')
      assert.equal(workCurve.points[0].resolvedByTemplate[0].timeFormatted, '9:30 AM')

      // Remove one slot curve via slotWeightPatch without dropping Morning
      await callTool('set_routine_task_config', {
        routineId: routine.routine.id,
        taskId: task.task.id,
        slotWeightPatch: { slotName: 'Work Hours', points: null },
      })
      const afterRemove = await callTool('get_routine', { routineId: routine.routine.id })
      assert.equal(afterRemove.data.orderedTasks[0].slotWeightsResolved.length, 1)
    } finally {
      await Promise.all([client.close(), server.close()])
      if (prevStateFile === undefined) delete process.env.TO_LIVE_STATE_FILE
      else process.env.TO_LIVE_STATE_FILE = prevStateFile
    }
  })
})

test('MCP personal rules tools manage category trees, master list, internalization toggle, batch organization, and delete modes', async () => {
  await withTempDir(async (dir) => {
    const filePath = path.join(dir, 'rules-state.json')
    await fs.writeFile(
      filePath,
      JSON.stringify({
        'to-live-settings': JSON.stringify({ state: { githubToken: 'keep-private' } }),
      }),
      'utf8'
    )

    const prevStateFile = process.env.TO_LIVE_STATE_FILE
    process.env.TO_LIVE_STATE_FILE = filePath

    const server = createToLiveMcpServer()
    const client = new Client({ name: 'rules-test-client', version: '1.0.0' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()

    const callTool = async (name: string, args: Record<string, unknown> = {}) => {
      const res = await client.callTool({ name, arguments: args })
      assert.equal(res.isError, undefined, `Expected ${name} to succeed, got: ${JSON.stringify(res)}`)
      return JSON.parse((res.content as { text: string }[])[0].text)
    }

    const callToolErr = async (name: string, args: Record<string, unknown> = {}) => {
      const res = await client.callTool({ name, arguments: args })
      assert.equal(res.isError, true, `Expected ${name} to fail, got: ${JSON.stringify(res)}`)
    }

    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

      // 1. Nested category tree creation via path & direct parentId
      const health = await callTool('manage_rule_category', {
        action: 'upsert',
        name: 'Health',
        description: 'Physical & mental health rules',
      })
      const sleep = await callTool('manage_rule_category', {
        action: 'upsert',
        name: 'Sleep',
        parentId: health.category.id,
      })

      // Reject self/descendant cycle reparenting
      await callToolErr('manage_rule_category', {
        action: 'upsert',
        categoryId: health.category.id,
        parentId: sleep.category.id,
      })

      // Create rule under nested path auto-creating "Wind-down" with mistake/learning/realization source fields
      const r1 = await callTool('create_rule', {
        title: 'No phone in bed',
        description: 'Charge phone outside arm reach',
        mistake: 'Scrolled until 2 AM three nights in a row',
        learning: 'Willpower fails at midnight; friction beats discipline',
        realization: 'Sleep protects every decision made the next day',
        categoryPath: 'Health > Sleep > Wind-down',
        createCategoryIfMissing: true,
      })
      assert.equal(r1.rule.categoryPath, 'Health > Sleep > Wind-down')
      assert.equal(r1.createdCategories, 1)
      assert.equal(r1.rule.mistake, 'Scrolled until 2 AM three nights in a row')
      assert.equal(r1.rule.learning, 'Willpower fails at midnight; friction beats discipline')
      assert.equal(r1.rule.realization, 'Sleep protects every decision made the next day')

      // Search matches mistake/learning/realization text
      const byRealization = await callTool('list_rules', {
        search: 'protects every decision',
        view: 'master',
      })
      assert.equal(byRealization.data.masterList.length, 1)
      assert.equal(byRealization.data.masterList[0].id, r1.rule.id)

      // Update & clear one source field with null
      const clearedMistake = await callTool('update_rule', {
        ruleId: r1.rule.id,
        mistake: null,
        realization: 'Rested mornings beat late-night scrolling',
      })
      assert.equal(clearedMistake.rule.mistake, undefined)
      assert.equal(clearedMistake.rule.realization, 'Rested mornings beat late-night scrolling')

      // Log repeat mistake events, search by event note, setCount, and remove event
      const rep1 = await callTool('log_rule_mistake', {
        ruleId: r1.rule.id,
        date: '2026-12-20',
        note: 'Kept doomscrolling after midnight',
      })
      assert.equal(rep1.mistakeCount, 1)
      const rep2 = await callTool('log_rule_mistake', {
        ruleId: r1.rule.id,
        date: '2026-12-24',
        note: 'Ignored bedtime alarm',
      })
      assert.equal(rep2.mistakeCount, 2)
      assert.equal(rep2.rule.mistakeEvents.length, 2)

      const byEventNote = await callTool('list_rules', {
        search: 'doomscrolling',
        view: 'master',
      })
      assert.equal(byEventNote.data.masterList.length, 1)
      assert.equal(byEventNote.data.stats.totalMistakeRepeats, 2)

      const setCnt = await callTool('log_rule_mistake', { ruleId: r1.rule.id, setCount: 4 })
      assert.equal(setCnt.mistakeCount, 4)

      const removedEv = await callTool('log_rule_mistake', {
        ruleId: r1.rule.id,
        removeEventId: rep2.rule.mistakeEvents[0].id,
      })
      assert.equal(removedEv.mistakeCount, 3)
      assert.equal(removedEv.rule.mistakeEvents.length, 1)

      const r2 = await callTool('create_rule', {
        title: 'Morning sunlight 10m',
        categoryId: health.category.id,
        internalized: true,
      })
      const r3 = await callTool('create_rule', {
        title: 'Write down top 1 task before sleeping',
        categoryId: null,
      })

      // 2. Toggle internalized
      const flipped = await callTool('toggle_rule_internalized', { ruleId: r1.rule.id })
      assert.equal(flipped.internalized, true)
      assert.ok(flipped.rule.internalizedAt)
      const unflipped = await callTool('toggle_rule_internalized', {
        ruleId: r1.rule.id,
        internalized: false,
      })
      assert.equal(unflipped.internalized, false)
      assert.equal(unflipped.rule.internalizedAt, undefined)

      // 3. Tree & Master list with recursive stats and filters
      const allRules = await callTool('list_rules', { view: 'both' })
      assert.equal(allRules.data.stats.total, 3)
      assert.equal(allRules.data.stats.internalized, 1)
      assert.equal(allRules.data.stats.active, 2)
      assert.equal(allRules.data.stats.uncategorized, 1)
      assert.equal(allRules.data.tree[0].category.name, 'Health')
      assert.equal(allRules.data.tree[0].stats.total, 2)
      assert.equal(allRules.data.tree[0].directStats.total, 1)
      assert.equal(allRules.data.masterList.length, 3)
      assert.equal(
        allRules.data.masterList.find((r: { id: string }) => r.id === r1.rule.id).categoryPath,
        'Health > Sleep > Wind-down'
      )

      // Filter by category with vs without descendants
      const withDesc = await callTool('list_rules', {
        categoryPath: 'Health',
        includeDescendants: true,
        view: 'master',
      })
      assert.equal(withDesc.data.masterList.length, 2)
      const directOnly = await callTool('list_rules', {
        categoryPath: 'Health',
        includeDescendants: false,
        view: 'master',
      })
      assert.equal(directOnly.data.masterList.length, 1)
      assert.equal(directOnly.data.masterList[0].id, r2.rule.id)

      // 4. Batch organize rules into a new branch & update internalized state
      const org = await callTool('organize_rules', {
        ensureCategoryPaths: ['Work > Deep Work'],
        moveRules: [
          {
            ruleId: r3.rule.id,
            categoryPath: 'Work > Deep Work',
            internalized: true,
          },
        ],
      })
      assert.equal(org.updatedRules, 1)
      assert.equal(org.stats.internalized, 2)
      assert.equal(org.stats.uncategorized, 0)

      // 5. Category delete modes: promote -> uncategorize -> cascade
      await callTool('manage_rule_category', {
        action: 'delete',
        categoryId: sleep.category.id,
        mode: 'promote',
      })
      const afterPromote = await callTool('list_rules', { view: 'master' })
      assert.equal(
        afterPromote.data.masterList.find((r: { id: string }) => r.id === r1.rule.id).categoryPath,
        'Health > Wind-down'
      )

      await callTool('manage_rule_category', {
        action: 'delete',
        categoryPath: 'Health > Wind-down',
        mode: 'uncategorize',
      })
      const afterUncat = await callTool('list_rules', { view: 'master' })
      assert.equal(
        afterUncat.data.masterList.find((r: { id: string }) => r.id === r1.rule.id).categoryPath,
        'Uncategorized'
      )

      await callTool('manage_rule_category', {
        action: 'delete',
        categoryPath: 'Work',
        mode: 'cascade',
      })
      const afterCascade = await callTool('list_rules', { view: 'master' })
      assert.equal(afterCascade.data.stats.total, 2) // r1 (uncategorized) + r2 (Health)

      // Delete individual rule
      await callTool('delete_rule', { ruleId: r1.rule.id })
      const finalRules = await callTool('list_rules', { view: 'master' })
      assert.equal(finalRules.data.stats.total, 1)

      // Settings untouched & to-live-rules persisted
      const raw = JSON.parse(await fs.readFile(filePath, 'utf8')) as Record<string, string>
      assert.ok(raw['to-live-rules'])
      assert.match(raw['to-live-settings'], /keep-private/)
    } finally {
      await Promise.all([client.close(), server.close()])
      if (prevStateFile === undefined) delete process.env.TO_LIVE_STATE_FILE
      else process.env.TO_LIVE_STATE_FILE = prevStateFile
    }
  })
})
