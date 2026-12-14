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
      assert.equal(tools.length, 49)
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
      assert.equal(listJson.result.tools.length, 49)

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
