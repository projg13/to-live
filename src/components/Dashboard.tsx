import { useState, useEffect, useRef } from 'react'
import { useSchedulerStore } from '../store/schedulerStore'
import { useTaskStore } from '../store/taskStore'
import { useAnchorStore } from '../store/anchorStore'
import { useBlockStore } from '../store/blockStore'
import { useRoutineStore } from '../store/routineStore'
import { useObligationStore } from '../store/obligationStore'
import { useRecoveryStore } from '../store/recoveryStore'
import { usePlannerStore } from '../store/plannerStore'
import { useSettingsStore } from '../store/settingsStore'
import { formatTime } from '../types/anchor'
import { fetchLiveQuote, type MotivationalQuote } from '../quotes'
import { subscribeCloudSyncStatus, syncWithCloud, type CloudSyncStatus } from '../cloudSync'
import SearchBar from './SearchBar'
import type { AdhocTask, ScheduledItem } from '../types/scheduler'
import type { ResolveContext } from '../store/schedulerStore'

// --- Custom SVGs for a polished, cute look ---
const UndoIcon = () => (
  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6" />
  </svg>
)

const ResetIcon = () => (
  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 1121.21 8H17" />
  </svg>
)

const ClockIcon = ({ className = "w-4 h-4" }: { className?: string }) => (
  <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
  </svg>
)

const CalendarIcon = () => (
  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
  </svg>
)

const PlusIcon = () => (
  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
  </svg>
)

const ActivityIcon = () => (
  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
  </svg>
)

const CheckIcon = () => (
  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
  </svg>
)





const TrashIcon = () => (
  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
  </svg>
)
const InfoIcon = () => (
  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
  </svg>
)

function getCurrentMinutes() {
  const now = new Date()
  return now.getHours() * 60 + now.getMinutes()
}

// Start each app launch anchored to an active committed time when available;
// switch to live clock once the user explicitly recalibrates or commits in-session.
let sessionClockMode: 'startup' | 'live' = 'startup'

function Dashboard() {
  const scheduler = useSchedulerStore()
  const { tasks } = useTaskStore()
  const { anchors, templates } = useAnchorStore()
  const { blocks } = useBlockStore()
  const { routines } = useRoutineStore()
  const { obligations, doneTasks: obligationDoneTasks } = useObligationStore()
  const { plans: recoveryPlans } = useRecoveryStore()
  const { dayPlans, weekPlan, calendarEvents } = usePlannerStore()

  const [selectedDay, setSelectedDay] = useState(0)
  const [showAdhocForm, setShowAdhocForm] = useState(false)
  const [showRecovery, setShowRecovery] = useState(false)

  const [showDoneAt, setShowDoneAt] = useState<string | null>(null)
  const [doneAtTime, setDoneAtTime] = useState('')
  const [showInfo, setShowInfo] = useState<string | null>(null)
  const [editingAdhocId, setEditingAdhocId] = useState<string | null>(null)
  const [showOffset, setShowOffset] = useState<string | null>(null)
  const [offsetSign, setOffsetSign] = useState<'+' | '-'>('+')
  const [offsetValue, setOffsetValue] = useState('')
  const [customRecalcTime, setCustomRecalcTime] = useState('')
  const [timelineSearch, setTimelineSearch] = useState('')

  const defaultHideDone = useSettingsStore((s) => s.defaultHideDone ?? true)
  const showDebug = scheduler.debugMode
  const [showCompleted, setShowCompleted] = useState(!defaultHideDone)
  const [cloudStatus, setCloudStatus] = useState<CloudSyncStatus | null>(null)

  useEffect(() => {
    setShowCompleted(!defaultHideDone)
  }, [defaultHideDone])

  useEffect(() => subscribeCloudSyncStatus(setCloudStatus), [])
  const [quote, setQuote] = useState<MotivationalQuote | null>(null)
  const [loadingQuote, setLoadingQuote] = useState(true)
  const quoteAbortRef = useRef<AbortController | null>(null)

  const loadNewQuote = async (excludeText?: string) => {
    quoteAbortRef.current?.abort()
    const controller = new AbortController()
    quoteAbortRef.current = controller
    setLoadingQuote(true)
    const next = await fetchLiveQuote(excludeText, controller.signal)
    if (!controller.signal.aborted) {
      setQuote(next)
      setLoadingQuote(false)
    }
  }

  useEffect(() => {
    void loadNewQuote()
    return () => {
      quoteAbortRef.current?.abort()
    }
  }, [])
  const debugTimeOverride = scheduler.debugTimeOverride
  const setDebugTimeOverride = scheduler.setDebugTimeOverride
  const debugDateOverride = scheduler.debugDateOverride
  const setDebugDateOverride = scheduler.setDebugDateOverride

  // Live clock — auto-updates every 30 seconds only when viewing Today
  const [currentTime, setCurrentTime] = useState(getCurrentMinutes)
  useEffect(() => {
    if (selectedDay !== 0) return
    setCurrentTime(getCurrentMinutes())
    const timer = setInterval(() => setCurrentTime(getCurrentMinutes()), 30000)
    return () => clearInterval(timer)
  }, [selectedDay])

  const [clockMode, setClockMode] = useState<'startup' | 'live'>(() => sessionClockMode)
  const updateClockMode = (mode: 'startup' | 'live') => {
    sessionClockMode = mode
    setClockMode(mode)
  }

  const activeCommitTime = Object.values(scheduler.committedTasks)[0] ?? null
  const isUsingCommitTime =
    debugTimeOverride === null && clockMode === 'startup' && activeCommitTime !== null

  // Virtual time: debug override, active committed time on app open, or real clock
  const virtualTime =
    debugTimeOverride ?? (isUsingCommitTime ? activeCommitTime : currentTime)

  const buildContext = (): ResolveContext => ({
    tasks: JSON.parse(JSON.stringify(tasks)),
    anchors: JSON.parse(JSON.stringify(anchors)),
    templates,
    blocks,
    routines,
    obligations,
    recoveryPlans,
    dayPlans,
    weekPlan: weekPlan.days,
    calendarEvents,
    baseDate: debugDateOverride ?? undefined,
    currentTimeMinutes: virtualTime,
  })

  useEffect(() => {
    scheduler.resolve(buildContext())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    tasks,
    anchors,
    blocks,
    routines,
    obligations,
    recoveryPlans,
    dayPlans,
    weekPlan,
    calendarEvents,
    scheduler.confirmedAnchors,
    scheduler.adhocTasks,
    scheduler.skippedTaskIds,
    scheduler.postponedTasks,
    scheduler.resolveVersion,
    scheduler.lastDoneAt,
    debugDateOverride,
    debugTimeOverride,
    virtualTime,
  ])

  const schedule = scheduler.schedule
  const daySchedule = schedule?.days[selectedDay]

  const maxWeight = daySchedule
    ? Math.max(...daySchedule.items.map((i) => i.weight), 1)
    : 1

  // Build timeline: interleave anchors + tasks + done items
  const timelineItems: { type: 'anchor' | 'task'; time: number; data: any }[] = []

  // Use resolved anchors from the schedule (they shift with overflow)
  if (daySchedule?.resolvedAnchors) {
    for (const ra of daySchedule.resolvedAnchors) {
      timelineItems.push({
        type: 'anchor',
        time: ra.actualTime,
        data: { id: ra.anchorId, name: ra.anchorName, spikeTime: ra.actualTime },
      })
    }
  }

  // Add done items
  const dayDoneItems = scheduler.doneItems.filter((i) => i.day === selectedDay)
  if (showCompleted) {
    for (const item of dayDoneItems) {
      timelineItems.push({ type: 'task', time: item.startMinutes, data: item })
    }
  }

  // Add active scheduled tasks (exclude done ones)
  if (daySchedule) {
    for (const item of daySchedule.items) {
      const itemIsDone = item.source === 'obligation'
            ? obligationDoneTasks.some((dk) => dk.startsWith(item.instanceKey + ':'))
            : scheduler.doneTasks.some((dk) => dk.startsWith(item.instanceKey + ':'))
      if (!itemIsDone) {
        timelineItems.push({ type: 'task', time: item.startMinutes, data: item })
      }
    }
  }

  // Sort by time, then: anchors first, active before background, then weight desc
  timelineItems.sort((a, b) => {
    if (a.time !== b.time) return a.time - b.time
    // Anchors always before tasks at the same time
    if (a.type !== b.type) return a.type === 'anchor' ? -1 : 1
    // For task items at the same time: non-background before background
    const aBg = a.type === 'task' && a.data.isBackground ? 1 : 0
    const bBg = b.type === 'task' && b.data.isBackground ? 1 : 0
    if (aBg !== bBg) return aBg - bBg
    // Then by weight descending (heavier = more important = first)
    const aW = a.type === 'task' ? (a.data.weight ?? 0) : 0
    const bW = b.type === 'task' ? (b.data.weight ?? 0) : 0
    return bW - aW
  })

  const timelineQuery = timelineSearch.trim().toLowerCase()
  const visibleTimelineItems = timelineQuery
    ? timelineItems.filter((entry) => {
        if (entry.type === 'anchor') {
          return String(entry.data.name ?? '').toLowerCase().includes(timelineQuery)
        }
        return `${entry.data.title ?? ''} ${entry.data.sourceName ?? ''} ${entry.data.source ?? ''}`
          .toLowerCase()
          .includes(timelineQuery)
      })
    : timelineItems

  return (
    <div className="space-y-6">
      {/* Clock + Recalculate + Controls */}
      <div className="bg-slate-900/60 backdrop-blur-md border border-slate-800/80 rounded-2xl p-5 shadow-lg shadow-indigo-950/10">
        <div className="flex flex-col items-center gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-slate-950 text-cyan-400 flex items-center justify-center border border-slate-800 shadow-inner">
              <ClockIcon className="w-5 h-5" />
            </div>
            <div>
              <div className="text-xs text-slate-400 font-semibold uppercase tracking-wider">
                {selectedDay > 0
                  ? 'Future Day Preview'
                  : debugTimeOverride !== null
                  ? 'Debug Time'
                  : isUsingCommitTime
                  ? 'Committed Time'
                  : 'Current Time'}
              </div>
              <div className={`font-mono text-2xl font-bold tracking-tight drop-shadow-[0_0_8px_rgba(34,211,238,0.25)] ${
                selectedDay > 0
                  ? 'text-indigo-300'
                  : debugTimeOverride !== null
                  ? 'text-amber-400'
                  : isUsingCommitTime
                  ? 'text-emerald-400'
                  : 'text-cyan-400'
              }`}>
                {selectedDay > 0 ? (daySchedule?.date ?? 'Full Day') : formatTime(virtualTime)}
              </div>
              {debugDateOverride && (
                <div className="text-[10px] text-amber-400/70 font-mono font-bold mt-0.5">
                  Date override: {debugDateOverride}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-2 w-full max-w-xs">
            <button
              onClick={() => {
                const liveNow = getCurrentMinutes()
                updateClockMode('live')
                setDebugTimeOverride(null) // Reset to live clock
                setCurrentTime(liveNow)
                scheduler.recalibrateFrom(liveNow, selectedDay)
              }}
              className="flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-sm font-bold bg-cyan-500 hover:bg-cyan-600 text-slate-950 shadow-md shadow-cyan-950/30 transition-all active:scale-95 cursor-pointer w-full"
            >
              <ResetIcon />
              Recalculate
            </button>
            {/* Unified Commit Return + Undo Span */}
            {(() => {
              const commitTime = activeCommitTime ?? scheduler.lastCommitTime ?? null
              const isViewingSnapshot =
                commitTime !== null &&
                (debugTimeOverride === commitTime ||
                  (isUsingCommitTime && commitTime === activeCommitTime))

              return (
                <div className="flex items-stretch w-full rounded-xl border border-slate-850 bg-slate-950/65 overflow-hidden shadow-sm">
                  {commitTime !== null && (
                    <>
                      <button
                        onClick={() => {
                          updateClockMode('startup')
                          setDebugTimeOverride(commitTime)
                          scheduler.recalibrateFrom(commitTime, selectedDay)
                        }}
                        className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-sm font-semibold transition-all active:scale-95 cursor-pointer truncate ${
                          isViewingSnapshot
                            ? 'bg-emerald-950/50 text-emerald-300 font-bold'
                            : 'bg-emerald-950/20 hover:bg-emerald-900/30 text-emerald-400'
                        }`}
                        title={`Recalculate from commit time (${formatTime(commitTime)})`}
                      >
                        📍 From {formatTime(commitTime)}
                      </button>
                      <div className="w-[1px] bg-slate-800 self-stretch" />
                    </>
                  )}
                  <button
                    onClick={() => scheduler.undo()}
                    className={`${commitTime !== null ? 'px-4' : 'flex-1'} flex items-center justify-center gap-1.5 py-2 text-sm font-semibold hover:bg-slate-900 text-slate-300 transition-all active:scale-95 cursor-pointer`}
                    title="Undo last action"
                  >
                    <UndoIcon />
                    Undo
                  </button>
                </div>
              )
            })()}
            <button
              onClick={() => {
                updateClockMode('startup')
                scheduler.clearSchedule()
              }}
              className="flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-semibold bg-slate-950/65 hover:bg-rose-950/30 text-rose-400 hover:text-rose-300 transition-all border border-slate-850 hover:border-rose-900/40 active:scale-95 cursor-pointer w-full"
            >
              <TrashIcon />
              Reset Schedule
            </button>
            {/* Custom time recalc */}
            <div className="flex items-center gap-1.5 w-full">
              <input
                type="time"
                value={customRecalcTime}
                onChange={(e) => setCustomRecalcTime(e.target.value)}
                className="flex-1 px-2 py-1.5 rounded-lg text-xs font-mono bg-slate-950 border border-slate-800 text-slate-300 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
              />
              <button
                onClick={() => {
                  if (!customRecalcTime) return
                  const [h, m] = customRecalcTime.split(':').map(Number)
                  const mins = h * 60 + m
                  setDebugTimeOverride(mins)
                  scheduler.recalibrateFrom(mins, selectedDay)
                }}
                disabled={!customRecalcTime}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all active:scale-95 cursor-pointer border ${
                  customRecalcTime
                    ? 'bg-indigo-950/30 hover:bg-indigo-900/30 text-indigo-400 border-indigo-800/30'
                    : 'bg-slate-950/40 text-slate-600 border-slate-850 cursor-not-allowed'
                }`}
              >
                ⏱ Go
              </button>
            </div>
          </div>
          {/* Show completed & Cloud Fetch buttons */}
          <div className="flex flex-wrap items-center justify-center gap-2">
            {cloudStatus?.configured && (
              <button
                onClick={() => void syncWithCloud()}
                disabled={cloudStatus.state === 'syncing'}
                className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all border active:scale-95 cursor-pointer flex items-center gap-1.5 ${
                  cloudStatus.state === 'conflict'
                    ? 'bg-amber-950/40 text-amber-300 border-amber-700/50'
                    : cloudStatus.state === 'error'
                    ? 'bg-rose-950/40 text-rose-300 border-rose-700/50'
                    : 'bg-cyan-950/30 hover:bg-cyan-900/40 text-cyan-300 border-cyan-800/40'
                }`}
                title={cloudStatus.lastError ?? `Fetch / sync latest changes from Cloud Run (v${cloudStatus.serverVersion})`}
              >
                <span>{cloudStatus.state === 'syncing' ? '⏳' : '☁️'}</span>
                {cloudStatus.state === 'syncing'
                  ? 'Fetching...'
                  : cloudStatus.state === 'conflict'
                  ? 'Sync Conflict'
                  : cloudStatus.state === 'error'
                  ? 'Retry Sync'
                  : `Fetch Cloud (v${cloudStatus.serverVersion})`}
              </button>
            )}
            <button
              onClick={() => setShowCompleted(!showCompleted)}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all border active:scale-95 cursor-pointer ${
                showCompleted
                  ? 'bg-emerald-950/30 text-emerald-400 border-emerald-800/40'
                  : 'bg-slate-950/65 text-slate-500 border-slate-850 hover:bg-slate-900'
              }`}
            >
              ✓ {showCompleted ? 'Hide Done' : 'Show Done'}
              {dayDoneItems.length > 0 && (
                <span className={`ml-1.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                  showCompleted ? 'bg-emerald-800/40 text-emerald-300' : 'bg-slate-800 text-slate-400'
                }`}>{dayDoneItems.length}</span>
              )}
            </button>
          </div>
        </div>

        {/* Collapsible Debug Panel */}
        {showDebug && (
          <div className="mt-4 pt-4 border-t border-amber-900/30 space-y-4 animate-in fade-in slide-in-from-top-2 duration-200">
            <div className="flex items-center gap-2 mb-2">
              <span className="text-[10px] font-bold text-amber-400/70 uppercase tracking-widest">Debug Controls</span>
              {(debugTimeOverride !== null || debugDateOverride !== null) && (
                <button
                  onClick={() => {
                    updateClockMode('live')
                    setDebugTimeOverride(null)
                    setDebugDateOverride(null)
                  }}
                  className="text-[10px] font-bold text-amber-400 hover:text-amber-300 underline cursor-pointer ml-2"
                >
                  Reset to live
                </button>
              )}
            </div>

            {/* Virtual Time Slider */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-400 flex items-center justify-between">
                <span>Virtual Time Override</span>
                <span className="font-mono text-amber-400/80 text-[11px]">
                  {debugTimeOverride !== null ? formatTime(debugTimeOverride) : 'Off (using live clock)'}
                </span>
              </label>
              <input
                type="range"
                min={0}
                max={1439}
                value={virtualTime}
                onChange={(e) => setDebugTimeOverride(Number(e.target.value))}
                className="w-full h-2 bg-slate-950 border border-slate-800 rounded-lg appearance-none cursor-pointer accent-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-500/20"
              />
              <div className="flex justify-between text-[10px] text-slate-500 font-mono px-1">
                <span>00:00</span>
                <span>06:00</span>
                <span>12:00</span>
                <span>18:00</span>
                <span>23:59</span>
              </div>
            </div>

            {/* Date Override */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-400">Date Override</label>
              <input
                type="date"
                value={debugDateOverride ?? ''}
                onChange={(e) => setDebugDateOverride(e.target.value || null)}
                className="text-xs px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-300 focus:ring-2 focus:ring-amber-500/20 focus:outline-none cursor-pointer w-full max-w-xs"
              />
              <p className="text-[10px] text-slate-500">
                Override the base date used for schedule resolution. Affects which day plans, obligations, and recurrence rules activate.
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Week tabs */}
      <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-none">
        {schedule?.days.map((day, i) => {
          const isSelected = selectedDay === i
          return (
            <button
              key={i}
              onClick={() => setSelectedDay(i)}
              className={`flex-none px-4 py-2.5 rounded-full text-xs font-bold tracking-wide transition-all active:scale-95 shadow-sm border cursor-pointer ${
                isSelected
                  ? 'bg-gradient-to-r from-cyan-500 to-indigo-500 text-white border-transparent shadow-md shadow-indigo-950/30'
                  : 'bg-slate-950/40 hover:bg-slate-900 text-slate-400 border-slate-900'
              }`}
            >
              {i === 0 ? 'Today' : new Date(day.date).toLocaleDateString('en-US', { weekday: 'short', day: 'numeric' })}
            </button>
          )
        }) ?? <div className="text-sm text-slate-500 animate-pulse py-2">Loading Week Planner...</div>}
      </div>

      {daySchedule && (
        <div className="space-y-6">
          {/* Day header & quick controls */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-900/60 pb-4">
            <div>
              <h2 className="text-xl font-bold tracking-tight text-slate-100">
                {daySchedule.dayPlanName}
              </h2>
              <div className="text-xs text-slate-450 mt-0.5 flex items-center gap-1.5">
                <CalendarIcon />
                {daySchedule.date}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => {
                  setShowAdhocForm(!showAdhocForm)
                  setShowRecovery(false)
                }}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold tracking-wide transition-all border cursor-pointer ${
                  showAdhocForm
                    ? 'bg-cyan-500 border-transparent text-slate-950 shadow-md shadow-cyan-950/40'
                    : 'bg-cyan-950/20 text-cyan-400 hover:bg-cyan-950/40 border-cyan-800/30'
                }`}
              >
                <PlusIcon />
                Ad-hoc
              </button>
              <button
                onClick={() => {
                  setShowRecovery(!showRecovery)
                  setShowAdhocForm(false)
                }}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold tracking-wide transition-all border cursor-pointer ${
                  showRecovery
                    ? 'bg-rose-500 border-transparent text-white shadow-md shadow-rose-950/40'
                    : 'bg-rose-950/20 text-rose-450 hover:bg-rose-950/40 border-rose-800/30'
                }`}
              >
                <ActivityIcon />
                Recovery
              </button>
            </div>
          </div>

          {/* Conditional panels */}
          {showAdhocForm && (
            <div className="bg-slate-950/30 border border-slate-850 rounded-2xl p-4 animate-in fade-in slide-in-from-top-2 duration-200">
              <AdhocTaskForm
                day={selectedDay}
                onAdd={(task) => {
                  scheduler.addAdhocTask(task)
                  setShowAdhocForm(false)
                }}
                onCancel={() => setShowAdhocForm(false)}
              />
            </div>
          )}

          {showRecovery && (
            <div className="bg-slate-950/30 border border-slate-850 rounded-2xl p-4 animate-in fade-in slide-in-from-top-2 duration-200">
              <RecoveryQuickPanel onClose={() => setShowRecovery(false)} />
            </div>
          )}

          {/* Live Motivational Quote */}
          <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-gradient-to-r from-slate-900/70 via-slate-900/50 to-indigo-950/30 border border-slate-800/80 shadow-sm">
            <div className="min-w-0">
              {quote ? (
                <>
                  <p className="text-xs sm:text-sm font-medium italic text-slate-200 leading-relaxed">
                    “{quote.text}”
                  </p>
                  <p className="text-[11px] font-semibold text-cyan-400/80 mt-0.5">
                    — {quote.author}
                  </p>
                </>
              ) : (
                <p className="text-xs italic text-slate-400 animate-pulse">
                  Loading fresh quote...
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => void loadNewQuote(quote?.text)}
              disabled={loadingQuote}
              className={`shrink-0 p-1.5 rounded-xl bg-slate-950/60 hover:bg-slate-900 text-slate-400 hover:text-cyan-400 border border-slate-800 transition-all active:scale-95 cursor-pointer ${
                loadingQuote ? 'animate-spin text-cyan-400' : ''
              }`}
              title="Fetch new quote"
              aria-label="Fetch new motivational quote"
            >
              <ResetIcon />
            </button>
          </div>

          <SearchBar
            value={timelineSearch}
            onChange={setTimelineSearch}
            placeholder="Search schedule tasks, sources, or anchors…"
            countLabel={`${visibleTimelineItems.length}/${timelineItems.length}`}
          />

          {/* Timeline: anchors + tasks interleaved */}
          <div className="relative pl-6 ml-4 border-l-2 border-dashed border-slate-800 space-y-6">
            {visibleTimelineItems.length === 0 && (
              <p className="text-sm italic text-slate-500 py-4 pl-2">
                {timelineQuery ? 'No scheduled items match your search.' : 'No items scheduled for today.'}
              </p>
            )}
            {visibleTimelineItems.map((entry, i) => {
              if (entry.type === 'anchor') {
                const anchor = entry.data as { id: string; name: string; spikeTime: number }
                const conf = daySchedule.confirmedAnchors.find((c) => c.anchorId === anchor.id)
                const displayTime = conf?.actualTime ?? anchor.spikeTime

                return (
                  <div
                    key={`anchor-${i}`}
                    className="relative group transition-all duration-300 hover:translate-x-1"
                  >
                    {/* Timeline Node Icon */}
                    <div className="absolute -left-[35px] top-1.5 w-6 h-6 rounded-full bg-indigo-950 text-indigo-400 flex items-center justify-center border-2 border-[#0b0f19] shadow-sm">
                      <ClockIcon className="w-3.5 h-3.5" />
                    </div>

                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-indigo-950/10 border border-indigo-900/30 rounded-2xl p-4">
                      <div className="flex items-center gap-3">
                        <span className="font-mono text-xs font-bold text-indigo-400 bg-indigo-950/40 px-2.5 py-1 rounded-lg border border-indigo-900/40">
                          {formatTime(displayTime)}
                        </span>
                        <div>
                          <strong className="text-slate-200 font-semibold">{anchor.name}</strong>
                          {conf && (
                            <span className="inline-flex items-center gap-1 text-[10px] text-indigo-455 font-bold ml-2 uppercase tracking-wider bg-indigo-950/50 px-1.5 py-0.5 rounded border border-indigo-900/20">
                              Confirmed
                              <button
                                type="button"
                                onClick={() => scheduler.unconfirmAnchor(anchor.id, selectedDay)}
                                className="text-slate-400 hover:text-rose-400 cursor-pointer ml-0.5"
                                title="Clear manual anchor lock"
                                aria-label={`Reset ${anchor.name} confirmation`}
                              >
                                ✕
                              </button>
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <input
                          type="time"
                          defaultValue={toTimeStr(displayTime)}
                          key={`anchor-input-${displayTime}`}
                          onBlur={(e) => {
                            if (e.target.value && e.target.value !== toTimeStr(displayTime)) {
                              const [h, m] = e.target.value.split(':').map(Number)
                              scheduler.confirmAnchor({
                                anchorId: anchor.id,
                                actualTime: (h || 0) * 60 + (m || 0),
                                day: selectedDay,
                              })
                            }
                          }}
                          className="text-xs px-2.5 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-250 focus:ring-2 focus:ring-indigo-500/25 focus:outline-none w-28 cursor-pointer"
                        />
                      </div>
                    </div>
                  </div>
                )
              }

              // Task item
              const item: ScheduledItem = entry.data
              const isDone = item.source === 'obligation'
                ? obligationDoneTasks.some((dk) => dk.startsWith(item.instanceKey + ':'))
                : scheduler.doneTasks.some((dk) => dk.startsWith(item.instanceKey + ':'))
              const isCurrent =
                selectedDay === 0 &&
                virtualTime >= item.startMinutes &&
                virtualTime < item.endMinutes
              const weightPct = Math.round((item.weight / maxWeight) * 100)
              const weightOffset = scheduler.weightOffsets[item.instanceKey] ?? 0

              let borderClass = 'border-slate-850 bg-slate-900/30'
              let glowDot = 'bg-slate-700'

              if (isCurrent) {
                borderClass = 'border-cyan-500/50 bg-cyan-950/10 shadow-lg shadow-cyan-950/15 ring-2 ring-cyan-500/10'
                glowDot = 'bg-cyan-400'
              } else if (isDone) {
                borderClass = 'border-slate-850/50 bg-slate-950/15 opacity-55'
                glowDot = 'bg-emerald-450'
              }

              return (
                <div
                  key={`task-${item.taskId}-${i}`}
                  className="relative group transition-all duration-300 hover:translate-x-1"
                >
                  {/* Timeline node marker */}
                  <div className="absolute -left-[35px] top-4 w-6 h-6 rounded-full bg-slate-950 flex items-center justify-center border-2 border-slate-800 shadow-sm z-10">
                    <span className={`w-2.5 h-2.5 rounded-full ${glowDot}`} />
                    {isCurrent && (
                      <span className="absolute w-2.5 h-2.5 rounded-full bg-cyan-400 animate-ping opacity-75" />
                    )}
                  </div>

                  <div className={`border rounded-2xl p-4 shadow-sm transition-all duration-300 ${borderClass}`}>
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                      
                      {/* Left: Weight, Time, and Title info */}
                      <div className="flex flex-wrap items-center gap-3">
                        {/* Weight progress bar */}
                        <div className="w-12 h-2.5 bg-slate-950 border border-slate-850 rounded-full overflow-hidden relative shadow-inner">
                          <div
                            className="h-full bg-gradient-to-r from-cyan-400 to-indigo-500 rounded-full shadow-[0_0_6px_rgba(34,211,238,0.45)]"
                            style={{ width: `${weightPct}%` }}
                          />
                        </div>

                        {/* Start/End Time block */}
                        <span className="font-mono text-xs font-bold text-slate-400 bg-slate-950/60 border border-slate-850 px-2.5 py-1 rounded-lg">
                          {formatTime(item.startMinutes)}–{formatTime(item.endMinutes)}
                        </span>

                        {/* Title & Status */}
                        <div className="flex items-center gap-2 flex-wrap">
                          {isCurrent && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider text-cyan-400 bg-cyan-950/40 border border-cyan-850/30 shadow-[0_0_6px_rgba(34,211,238,0.15)] animate-pulse">
                              Now
                            </span>
                          )}
                          <span className={`font-semibold text-slate-202 ${item.isBackground ? 'italic text-slate-450' : ''} ${isDone ? 'line-through text-slate-500' : ''}`}>
                            {item.isBackground ? '☁️ ' : ''}
                            {item.title}
                          </span>
                          <button
                            onClick={(e) => {
                              e.stopPropagation()
                              const key = `${item.taskId}-${item.startMinutes}`
                              setShowInfo(showInfo === key ? null : key)
                            }}
                            className="p-1 rounded bg-slate-950/65 hover:bg-slate-900 text-slate-400 hover:text-cyan-400 border border-slate-850 cursor-pointer"
                            title="Task Info Details"
                          >
                            <InfoIcon />
                          </button>
                          {isDone && (
                            <span className="inline-flex items-center gap-0.5 text-[9px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded bg-emerald-950/35 text-emerald-400 border border-emerald-800/30">
                              Done
                            </span>
                          )}
                        </div>

                        <span className="text-[10px] text-slate-500 font-bold tracking-wide">
                          w:{Math.round(item.weight)}
                        </span>
                        {item.shrunkFromMinutes !== undefined && item.shrunkFromMinutes > (item.endMinutes - item.startMinutes) && (
                          <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-md bg-amber-950/40 text-amber-300 border border-amber-700/40">
                            🗜️ {item.shrunkFromMinutes}m → {item.endMinutes - item.startMinutes}m
                          </span>
                        )}

                        {/* Read-only: time remaining + expiry remaining (Today only) */}
                        {selectedDay === 0 && (() => {
                          const commitTime = scheduler.committedTasks[item.instanceKey]
                          const duration = item.endMinutes - item.startMinutes
                          // If committed, remaining = commitTime + duration - now
                          // If not committed, remaining = endMinutes - now (drifts with resolves)
                          const expectedEnd = commitTime !== undefined
                            ? commitTime + duration
                            : item.endMinutes
                          const rem = expectedEnd - virtualTime
                          if (isDone || rem <= 0) return null
                          const h = Math.floor(rem / 60)
                          const m = rem % 60
                          return (
                            <span className={`text-[10px] font-mono tracking-wide ${
                              commitTime !== undefined ? 'text-emerald-400 font-bold' : 'text-slate-450'
                            }`}>
                              {commitTime !== undefined ? '🔒 ' : ''}
                              {h > 0 ? `${h}h ${m}m left` : `${m}m left`}
                            </span>
                          )
                        })()}
                        {item.expiryTime !== undefined && (
                          selectedDay === 0 ? (
                            <span className={`text-[10px] font-mono font-bold tracking-wide px-1.5 py-0.5 rounded-md border ${
                              item.expiryTime - virtualTime <= 15
                                ? 'text-rose-400 bg-rose-950/20 border-rose-900/30'
                                : item.expiryTime - virtualTime <= 60
                                  ? 'text-amber-400 bg-amber-950/20 border-amber-900/30'
                                  : 'text-slate-450 bg-slate-950/40 border-slate-850'
                            }`}>
                              ⏳ {item.expiryTime - virtualTime <= 0
                                ? 'expired'
                                : `${item.expiryTime - virtualTime}m left`}
                            </span>
                          ) : (
                            <span className="text-[10px] font-mono font-bold tracking-wide px-1.5 py-0.5 rounded-md border text-slate-450 bg-slate-950/40 border-slate-850">
                              ⏳ exp {formatTime(item.expiryTime)}
                            </span>
                          )
                        )}
                      </div>

                      {/* Right: Actions */}
                      <div className="flex items-center gap-1.5 flex-wrap self-end lg:self-auto">
                        {!isDone && (
                          <button
                            onClick={() => {
                              setShowDoneAt(showDoneAt === item.instanceKey ? null : item.instanceKey)
                              setDoneAtTime(toTimeStr(currentTime))
                            }}
                            className="flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-semibold bg-emerald-950/30 hover:bg-emerald-900/30 text-emerald-400 border border-emerald-800/30 transition-all active:scale-95 cursor-pointer"
                          >
                            <CheckIcon />
                            Done
                          </button>
                        )}
                        {/* Commit / Uncommit */}
                        {!isDone && isCurrent && !scheduler.committedTasks[item.instanceKey] && (
                          <button
                            onClick={() => {
                              // Keep live clock ticking for duration countdown when committing during a live session
                              if (!isUsingCommitTime && debugTimeOverride === null) {
                                updateClockMode('live')
                              }
                              scheduler.commitTask(item.instanceKey, virtualTime)
                            }}
                            className="flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-semibold bg-indigo-950/30 hover:bg-indigo-900/30 text-indigo-400 border border-indigo-800/30 transition-all active:scale-95 cursor-pointer"
                            title="Lock start time for accurate time remaining"
                          >
                            ▶ Commit
                          </button>
                        )}
                        {!isDone && isCurrent && scheduler.committedTasks[item.instanceKey] !== undefined && (
                          <button
                            onClick={() => scheduler.uncommitTask(item.instanceKey)}
                            className="flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-semibold bg-amber-950/30 hover:bg-amber-900/30 text-amber-400 border border-amber-800/30 transition-all active:scale-95 cursor-pointer"
                            title="Remove locked start time"
                          >
                            ⏹ Uncommit
                          </button>
                        )}
                        {isDone && item.source !== 'obligation' && (
                          <button
                            onClick={() => scheduler.unmarkTask(item.instanceKey)}
                            className="px-2.5 py-1 rounded-xl text-xs font-semibold bg-cyan-950/30 hover:bg-cyan-900/30 text-cyan-400 border border-cyan-800/30 transition-all active:scale-95 cursor-pointer"
                          >
                            Undo
                          </button>
                        )}
                        {/* Clone as ad-hoc */}
                        {!isDone && (
                          <button
                            onClick={() => {
                              const duration = item.endMinutes - item.startMinutes
                              scheduler.addAdhocTask({
                                id: `adhoc-clone-${Date.now()}`,
                                title: `${item.title} (ad-hoc)`,
                                durationMinutes: duration,
                                startTime: virtualTime,
                                day: selectedDay,
                                weight: Math.round(item.weight),
                              })
                            }}
                            className="p-1 px-1.5 rounded-xl bg-slate-950/40 hover:bg-slate-900 text-slate-400 border border-slate-850 transition-all active:scale-95 cursor-pointer"
                            title="Clone as ad-hoc task"
                          >
                            📋
                          </button>
                        )}
                        {/* Weight offset toggle button */}
                        {!isDone && (
                          <button
                            onClick={() => {
                              if (showOffset === item.instanceKey) {
                                setShowOffset(null)
                              } else {
                                setShowOffset(item.instanceKey)
                                setOffsetSign(weightOffset < 0 ? '-' : '+')
                                setOffsetValue(weightOffset !== 0 ? String(Math.abs(weightOffset)) : '')
                              }
                            }}
                            className={`flex items-center gap-1 px-2 py-1 rounded-xl text-[10px] font-semibold border transition-all active:scale-95 cursor-pointer ${
                              weightOffset !== 0
                                ? weightOffset > 0
                                  ? 'bg-emerald-950/30 text-emerald-400 border-emerald-800/30'
                                  : 'bg-rose-950/30 text-rose-400 border-rose-800/30'
                                : 'bg-slate-950/60 text-slate-400 border-slate-850 hover:bg-slate-900'
                            }`}
                            title="Adjust weight offset"
                          >
                            ⚖️{weightOffset !== 0 && <span>{weightOffset > 0 ? '+' : ''}{weightOffset}</span>}
                          </button>
                        )}
                        {item.source === 'adhoc' && (
                          <>
                            <button
                              onClick={() => setEditingAdhocId(editingAdhocId === item.taskId ? null : item.taskId)}
                              className={`p-1 rounded-xl transition-all cursor-pointer border ${
                                editingAdhocId === item.taskId
                                  ? 'bg-cyan-950/30 text-cyan-400 border-cyan-800/30'
                                  : 'bg-slate-950/40 hover:bg-slate-900 text-slate-400 border-slate-850'
                              }`}
                              title="Edit ad-hoc task"
                            >
                              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3">
                                <path d="M13.488 2.513a1.75 1.75 0 0 0-2.475 0L3.22 10.303a.75.75 0 0 0-.178.311l-.883 3.12a.75.75 0 0 0 .926.926l3.12-.883a.75.75 0 0 0 .31-.178l7.794-7.79a1.75 1.75 0 0 0 0-2.476l-.82-.82ZM11.72 3.22a.25.25 0 0 1 .354 0l.82.82a.25.25 0 0 1 0 .353L5.66 11.627l-1.884.534.534-1.884 7.41-7.058Z" />
                              </svg>
                            </button>
                            <button
                              onClick={() => scheduler.removeAdhocTask(item.taskId)}
                              className="p-1 rounded-xl bg-rose-950/30 hover:bg-rose-900/30 text-rose-450 border border-rose-800/30 transition-all cursor-pointer"
                            >
                              <TrashIcon />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Conditional: Done at time picker */}
                    {showDoneAt === item.instanceKey && (
                      <div className="mt-3 ml-2 pl-4 border-l-2 border-emerald-450 flex flex-wrap gap-2 items-center bg-emerald-950/10 border border-emerald-900/20 p-3 rounded-xl">
                        <span className="text-xs font-bold text-slate-400">Done at:</span>
                        <input
                          type="time"
                          defaultValue={doneAtTime}
                          onChange={(e) => setDoneAtTime(e.target.value)}
                          className="text-xs px-2 py-1 bg-slate-950 border border-slate-800 rounded-lg text-slate-300 focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer"
                        />
                        <button
                          onClick={() => {
                            if (doneAtTime) {
                              const [h, m] = doneAtTime.split(':').map(Number)
                              scheduler.markDoneAt(item.instanceKey, (h || 0) * 60 + (m || 0), selectedDay)
                            } else {
                              scheduler.markDone(item.instanceKey)
                            }
                            setDebugTimeOverride(null) // Return to live clock
                            setShowDoneAt(null)
                            setDoneAtTime('')
                          }}
                          className="px-2.5 py-1 text-xs font-bold bg-emerald-500 hover:bg-emerald-600 text-slate-950 rounded-lg transition-all cursor-pointer"
                        >
                          Confirm
                        </button>
                        <button
                          onClick={() => {
                            scheduler.markDone(item.instanceKey)
                            setDebugTimeOverride(null) // Return to live clock
                            setCurrentTime(getCurrentMinutes())
                            setShowDoneAt(null)
                            setDoneAtTime('')
                          }}
                          className="px-2.5 py-1 text-xs font-semibold bg-slate-900 hover:bg-slate-850 border border-slate-800 text-slate-300 rounded-lg transition-all cursor-pointer"
                        >
                          Now
                        </button>
                        <button
                          onClick={() => {
                            setShowDoneAt(null)
                            setDoneAtTime('')
                          }}
                          className="px-2.5 py-1 text-xs font-semibold text-slate-450 hover:text-slate-200 transition-all cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    )}

                    {/* Conditional: Weight offset panel */}
                    {showOffset === item.instanceKey && (
                      <div className="mt-3 ml-2 pl-4 border-l-2 border-indigo-400 flex flex-wrap gap-2 items-center bg-indigo-950/10 border border-indigo-900/20 p-3 rounded-xl">
                        <span className="text-xs font-bold text-slate-400">Offset:</span>
                        <button
                          type="button"
                          onClick={() => setOffsetSign(offsetSign === '+' ? '-' : '+')}
                          className={`px-2.5 py-1 rounded-lg text-sm font-extrabold cursor-pointer transition-all ${
                            offsetSign === '-' ? 'bg-rose-950/40 text-rose-400 border border-rose-800/30' : 'bg-emerald-950/40 text-emerald-400 border border-emerald-800/30'
                          }`}
                        >
                          {offsetSign}
                        </button>
                        <input
                          type="number"
                          min="0"
                          value={offsetValue}
                          placeholder="0"
                          onChange={(e) => setOffsetValue(e.target.value)}
                          className="w-16 text-xs px-2 py-1 bg-slate-950 border border-slate-800 rounded-lg text-slate-300 focus:ring-1 focus:ring-indigo-500 focus:outline-none"
                        />
                        <button
                          onClick={() => {
                            const val = parseInt(offsetValue, 10)
                            if (!isNaN(val) && val > 0) {
                              scheduler.setWeightOffset(item.instanceKey, val * (offsetSign === '-' ? -1 : 1))
                            } else {
                              scheduler.clearWeightOffset(item.instanceKey)
                            }
                            setShowOffset(null)
                          }}
                          className="px-2.5 py-1 text-xs font-bold bg-indigo-500 hover:bg-indigo-600 text-white rounded-lg transition-all cursor-pointer"
                        >
                          Apply
                        </button>
                        {weightOffset !== 0 && (
                          <button
                            onClick={() => {
                              scheduler.clearWeightOffset(item.instanceKey)
                              setShowOffset(null)
                            }}
                            className="px-2.5 py-1 text-xs font-semibold bg-slate-900 hover:bg-slate-850 border border-slate-800 text-slate-300 rounded-lg transition-all cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                        <button
                          onClick={() => setShowOffset(null)}
                          className="px-2.5 py-1 text-xs font-semibold text-slate-450 hover:text-slate-200 transition-all cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    )}

                    {/* Conditional: Ad-hoc task inline edit */}
                    {editingAdhocId === item.taskId && item.source === 'adhoc' && (() => {
                      const adhocTask = scheduler.adhocTasks.find((t) => t.id === item.taskId)
                      if (!adhocTask) return null
                      return (
                        <div className="mt-3 ml-2 pl-4 border-l-2 border-cyan-400 bg-cyan-950/10 border border-cyan-900/20 p-3 rounded-xl space-y-3">
                          <div className="text-[10px] font-bold text-cyan-400 uppercase tracking-widest">Edit Ad-hoc Task</div>
                          <div className="grid grid-cols-2 gap-2">
                            <div className="col-span-2">
                              <label className="text-[10px] text-slate-500 font-bold uppercase block mb-0.5">Title</label>
                              <input
                                type="text"
                                defaultValue={adhocTask.title}
                                onBlur={(e) => scheduler.updateAdhocTask(item.taskId, { title: e.target.value })}
                                className="text-sm px-2.5 py-1.5 w-full bg-slate-950 border border-slate-800 rounded-lg text-slate-200 focus:ring-1 focus:ring-cyan-500 focus:outline-none"
                              />
                            </div>
                            <div>
                              <label className="text-[10px] text-slate-500 font-bold uppercase block mb-0.5">Start time</label>
                              <input
                                type="time"
                                defaultValue={`${String(Math.floor(adhocTask.startTime / 60)).padStart(2, '0')}:${String(adhocTask.startTime % 60).padStart(2, '0')}`}
                                onChange={(e) => {
                                  const [h, m] = e.target.value.split(':').map(Number)
                                  scheduler.updateAdhocTask(item.taskId, { startTime: (h || 0) * 60 + (m || 0) })
                                }}
                                className="text-xs px-2 py-1.5 w-full bg-slate-950 border border-slate-800 rounded-lg text-slate-300 focus:ring-1 focus:ring-cyan-500 focus:outline-none cursor-pointer"
                              />
                            </div>
                            <div>
                              <label className="text-[10px] text-slate-500 font-bold uppercase block mb-0.5">Duration (min)</label>
                              <input
                                type="number"
                                defaultValue={adhocTask.durationMinutes}
                                onBlur={(e) => scheduler.updateAdhocTask(item.taskId, { durationMinutes: Number(e.target.value) || 5 })}
                                className="text-xs px-2 py-1.5 w-full bg-slate-950 border border-slate-800 rounded-lg text-slate-300 focus:ring-1 focus:ring-cyan-500 focus:outline-none"
                              />
                            </div>
                            <div>
                              <label className="text-[10px] text-slate-500 font-bold uppercase block mb-0.5">Weight</label>
                              <input
                                type="number"
                                defaultValue={adhocTask.weight}
                                onBlur={(e) => scheduler.updateAdhocTask(item.taskId, { weight: Number(e.target.value) || 100 })}
                                className="text-xs px-2 py-1.5 w-full bg-slate-950 border border-slate-800 rounded-lg text-slate-300 focus:ring-1 focus:ring-cyan-500 focus:outline-none"
                              />
                            </div>
                          </div>
                          <button
                            onClick={() => setEditingAdhocId(null)}
                            className="text-[10px] font-bold text-cyan-400 hover:text-cyan-300 cursor-pointer transition-colors"
                          >
                            ✓ Done editing
                          </button>
                        </div>
                      )
                    })()}

                    {/* Conditional: Prepone form */}


                    {/* Conditional: Info Details */}
                    {showInfo === `${item.taskId}-${item.startMinutes}` && (
                      <div className="mt-3 p-3.5 bg-slate-950/80 border border-slate-850 rounded-xl space-y-2 text-xs">
                        <div className="flex justify-between items-center border-b border-slate-850 pb-1.5 mb-1.5">
                          <span className="font-bold text-slate-205">Scheduling Metadata</span>
                          <span className="text-[10px] text-slate-500 font-mono">ID: {item.taskId}</span>
                        </div>
                        <div className="grid grid-cols-2 gap-x-4 gap-y-2">
                          <div>
                            <span className="text-[10px] text-slate-500 font-bold uppercase tracking-wider block">Source type</span>
                            <span className="text-slate-350 capitalize font-medium">{item.source}</span>
                          </div>
                          {item.sourceName && (
                            <div>
                              <span className="text-[10px] text-slate-500 font-bold uppercase tracking-wider block">Origin name</span>
                              <span className="text-slate-300 font-semibold">{item.sourceName}</span>
                            </div>
                          )}
                          <div>
                            <span className="text-[10px] text-slate-500 font-bold uppercase tracking-wider block">Resolved weight</span>
                            <span className="text-cyan-405 font-mono font-bold">{Math.round(item.weight)}</span>
                          </div>
                          {item.sourceId && (
                            <div className="col-span-2">
                              <span className="text-[10px] text-slate-500 font-bold uppercase tracking-wider block">Origin ID</span>
                              <span className="text-slate-400 font-mono text-[10px] break-all">{item.sourceId}</span>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                  </div>
                </div>
              )
            })}
          </div>

          {/* Overflow: tasks that couldn't fit before cutoff */}
          {daySchedule.overflowItems && daySchedule.overflowItems.length > 0 && (
            <div className="mt-6 border border-amber-900/30 bg-amber-950/10 rounded-2xl p-4 space-y-3">
              <div className="flex items-center gap-2 text-amber-400 text-sm font-bold">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
                </svg>
                Overflow ({daySchedule.overflowItems.length} tasks can't fit today)
              </div>
              <div className="space-y-2">
              {daySchedule.overflowItems.map((item, idx) => {
                  const ofWeight = scheduler.weightOffsets[item.instanceKey] ?? 0
                  return (
                  <div key={`overflow-${idx}`} className="space-y-2">
                    <div
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-amber-950/15 border border-amber-900/20 rounded-xl text-xs"
                    >
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-amber-300">{item.title}</span>
                        <span className="text-amber-500/60 font-mono text-[10px]">
                          {item.endMinutes - item.startMinutes}m
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-amber-500/80 text-[10px] font-bold uppercase tracking-wider">
                          {item.source}
                        </span>
                        <span className="text-amber-400/60 font-mono text-[10px]">
                          w:{Math.round(item.weight)}
                        </span>
                        <button
                          onClick={() => {
                            if (showOffset === item.instanceKey) {
                              setShowOffset(null)
                            } else {
                              setShowOffset(item.instanceKey)
                              setOffsetSign(ofWeight < 0 ? '-' : '+')
                              setOffsetValue(ofWeight !== 0 ? String(Math.abs(ofWeight)) : '')
                            }
                          }}
                          className={`flex items-center gap-1 px-2 py-1 rounded-xl text-[10px] font-semibold border transition-all active:scale-95 cursor-pointer ${
                            ofWeight !== 0
                              ? ofWeight > 0
                                ? 'bg-emerald-950/30 text-emerald-400 border-emerald-800/30'
                                : 'bg-rose-950/30 text-rose-400 border-rose-800/30'
                              : 'bg-slate-950/60 text-slate-400 border-slate-850 hover:bg-slate-900'
                          }`}
                          title="Adjust weight offset"
                        >
                          ⚖️{ofWeight !== 0 && <span>{ofWeight > 0 ? '+' : ''}{ofWeight}</span>}
                        </button>
                        {item.source === 'adhoc' && (
                          <>
                            <button
                              onClick={() => setEditingAdhocId(editingAdhocId === item.taskId ? null : item.taskId)}
                              className={`p-1 rounded-xl transition-all cursor-pointer border ${
                                editingAdhocId === item.taskId
                                  ? 'bg-cyan-950/30 text-cyan-400 border-cyan-800/30'
                                  : 'bg-slate-950/40 hover:bg-slate-900 text-slate-400 border-slate-850'
                              }`}
                              title="Edit ad-hoc task"
                            >
                              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3">
                                <path d="M13.488 2.513a1.75 1.75 0 0 0-2.475 0L3.22 10.303a.75.75 0 0 0-.178.311l-.883 3.12a.75.75 0 0 0 .926.926l3.12-.883a.75.75 0 0 0 .31-.178l7.794-7.79a1.75 1.75 0 0 0 0-2.476l-.82-.82ZM11.72 3.22a.25.25 0 0 1 .354 0l.82.82a.25.25 0 0 1 0 .353L5.66 11.627l-1.884.534.534-1.884 7.41-7.058Z" />
                              </svg>
                            </button>
                            <button
                              onClick={() => scheduler.removeAdhocTask(item.taskId)}
                              className="p-1 rounded-xl bg-rose-950/30 hover:bg-rose-900/30 text-rose-450 border border-rose-800/30 transition-all cursor-pointer"
                            >
                              <TrashIcon />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                    {showOffset === item.instanceKey && (
                      <div className="ml-2 pl-4 border-l-2 border-indigo-400 flex flex-wrap gap-2 items-center bg-indigo-950/10 border border-indigo-900/20 p-3 rounded-xl">
                        <span className="text-xs font-bold text-slate-400">Offset:</span>
                        <button
                          type="button"
                          onClick={() => setOffsetSign(offsetSign === '+' ? '-' : '+')}
                          className={`px-2.5 py-1 rounded-lg text-sm font-extrabold cursor-pointer transition-all ${
                            offsetSign === '-' ? 'bg-rose-950/40 text-rose-400 border border-rose-800/30' : 'bg-emerald-950/40 text-emerald-400 border border-emerald-800/30'
                          }`}
                        >
                          {offsetSign}
                        </button>
                        <input
                          type="number"
                          min="0"
                          value={offsetValue}
                          placeholder="0"
                          onChange={(e) => setOffsetValue(e.target.value)}
                          className="w-16 text-xs px-2 py-1 bg-slate-950 border border-slate-800 rounded-lg text-slate-300 focus:ring-1 focus:ring-indigo-500 focus:outline-none"
                        />
                        <button
                          onClick={() => {
                            const val = parseInt(offsetValue, 10)
                            if (!isNaN(val) && val > 0) {
                              scheduler.setWeightOffset(item.instanceKey, val * (offsetSign === '-' ? -1 : 1))
                            } else {
                              scheduler.clearWeightOffset(item.instanceKey)
                            }
                            setShowOffset(null)
                          }}
                          className="px-2.5 py-1 text-xs font-bold bg-indigo-500 hover:bg-indigo-600 text-white rounded-lg transition-all cursor-pointer"
                        >
                          Apply
                        </button>
                        {ofWeight !== 0 && (
                          <button
                            onClick={() => {
                              scheduler.clearWeightOffset(item.instanceKey)
                              setShowOffset(null)
                            }}
                            className="px-2.5 py-1 text-xs font-semibold bg-slate-900 hover:bg-slate-850 border border-slate-800 text-slate-300 rounded-lg transition-all cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                        <button
                          onClick={() => setShowOffset(null)}
                          className="px-2.5 py-1 text-xs font-semibold text-slate-450 hover:text-slate-200 transition-all cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                    {editingAdhocId === item.taskId && item.source === 'adhoc' && (() => {
                      const adhocTask = scheduler.adhocTasks.find((t) => t.id === item.taskId)
                      if (!adhocTask) return null
                      return (
                        <div className="ml-2 pl-4 border-l-2 border-cyan-400 bg-cyan-950/10 border border-cyan-900/20 p-3 rounded-xl space-y-3">
                          <div className="text-[10px] font-bold text-cyan-400 uppercase tracking-widest">Edit Ad-hoc Task</div>
                          <div className="grid grid-cols-2 gap-2">
                            <div className="col-span-2">
                              <label className="text-[10px] text-slate-500 font-bold uppercase block mb-0.5">Title</label>
                              <input
                                type="text"
                                defaultValue={adhocTask.title}
                                onBlur={(e) => scheduler.updateAdhocTask(item.taskId, { title: e.target.value })}
                                className="text-sm px-2.5 py-1.5 w-full bg-slate-950 border border-slate-800 rounded-lg text-slate-200 focus:ring-1 focus:ring-cyan-500 focus:outline-none"
                              />
                            </div>
                            <div>
                              <label className="text-[10px] text-slate-500 font-bold uppercase block mb-0.5">Start time</label>
                              <input
                                type="time"
                                defaultValue={`${String(Math.floor(adhocTask.startTime / 60)).padStart(2, '0')}:${String(adhocTask.startTime % 60).padStart(2, '0')}`}
                                onChange={(e) => {
                                  const [h, m] = e.target.value.split(':').map(Number)
                                  scheduler.updateAdhocTask(item.taskId, { startTime: (h || 0) * 60 + (m || 0) })
                                }}
                                className="text-xs px-2 py-1.5 w-full bg-slate-950 border border-slate-800 rounded-lg text-slate-300 focus:ring-1 focus:ring-cyan-500 focus:outline-none cursor-pointer"
                              />
                            </div>
                            <div>
                              <label className="text-[10px] text-slate-500 font-bold uppercase block mb-0.5">Duration (min)</label>
                              <input
                                type="number"
                                defaultValue={adhocTask.durationMinutes}
                                onBlur={(e) => scheduler.updateAdhocTask(item.taskId, { durationMinutes: Number(e.target.value) || 5 })}
                                className="text-xs px-2 py-1.5 w-full bg-slate-950 border border-slate-800 rounded-lg text-slate-300 focus:ring-1 focus:ring-cyan-500 focus:outline-none"
                              />
                            </div>
                            <div>
                              <label className="text-[10px] text-slate-500 font-bold uppercase block mb-0.5">Weight</label>
                              <input
                                type="number"
                                defaultValue={adhocTask.weight}
                                onBlur={(e) => scheduler.updateAdhocTask(item.taskId, { weight: Number(e.target.value) || 100 })}
                                className="text-xs px-2 py-1.5 w-full bg-slate-950 border border-slate-800 rounded-lg text-slate-300 focus:ring-1 focus:ring-cyan-500 focus:outline-none"
                              />
                            </div>
                          </div>
                          <button
                            onClick={() => setEditingAdhocId(null)}
                            className="text-[10px] font-bold text-cyan-400 hover:text-cyan-300 cursor-pointer transition-colors"
                          >
                            ✓ Done editing
                          </button>
                        </div>
                      )
                    })()}
                  </div>
                  )
                })}
              </div>
              <p className="text-[10px] text-amber-500/50 italic">
                Adjust weights or remove tasks to fit these into today's schedule.
              </p>
            </div>
          )}

          {/* Patch 0005: Solver Diagnostics & Exact-Fit Callouts Banner */}
          {daySchedule?.diagnostics && daySchedule.diagnostics.length > 0 && (
            <div className="mt-6 space-y-2">
              {daySchedule.diagnostics.map((diag, dIdx) => {
                const isTie = diag.kind === 'WEIGHT_TIE_AMBIGUITY'
                const isShrunk = diag.kind === 'INTRUDER_SHRUNK'
                const isShared = diag.kind === 'EQUAL_PRIORITY_SHARED'
                const styleClass = isTie
                  ? 'bg-rose-950/30 border-rose-500/40 text-rose-200'
                  : isShrunk
                    ? 'bg-amber-950/30 border-amber-500/40 text-amber-200'
                    : isShared
                      ? 'bg-indigo-950/30 border-indigo-500/40 text-indigo-200'
                      : 'bg-slate-900/60 border-slate-700 text-slate-300'
                return (
                  <div key={dIdx} className={`p-3.5 rounded-2xl border text-xs space-y-1 ${styleClass}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-extrabold text-[10px] uppercase tracking-wider px-2 py-0.5 rounded bg-black/30">
                        {diag.kind}
                      </span>
                      {diag.windowStart !== undefined && diag.windowEnd !== undefined && (
                        <span className="font-mono text-[11px] opacity-80">
                          Window: {formatTime(diag.windowStart)}–{formatTime(diag.windowEnd)}
                        </span>
                      )}
                    </div>
                    <p className="font-semibold">{diag.message}</p>
                    {diag.suggestion && (
                      <p className="text-[11px] opacity-85 italic">💡 {diag.suggestion}</p>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// --- Inner Components Styled Beautifully ---

function AdhocTaskForm({
  day,
  onAdd,
  onCancel,
}: {
  day: number
  onAdd: (task: AdhocTask) => void
  onCancel: () => void
}) {
  const [title, setTitle] = useState('')
  const [startTime, setStartTime] = useState('')
  const [endTime, setEndTime] = useState('')
  const [duration, setDuration] = useState(30)
  const [weight, setWeight] = useState(100)

  return (
    <div className="space-y-4">
      <h3 className="text-sm font-bold text-slate-200 flex items-center gap-1.5">
        <PlusIcon /> Add Ad-hoc Task
      </h3>
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-3">
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Task title..."
          className="text-sm px-3.5 py-2 bg-slate-955 border border-slate-800 rounded-xl text-slate-200 placeholder-slate-500 focus:ring-2 focus:ring-cyan-500/20 focus:outline-none"
        />
        <div className="flex items-center gap-1.5 bg-slate-955 border border-slate-800 rounded-xl px-3 text-sm">
          <span className="text-slate-450 font-semibold">Starts:</span>
          <input
            type="time"
            defaultValue={startTime}
            onChange={(e) => setStartTime(e.target.value)}
            className="w-full bg-transparent border-none text-slate-200 focus:outline-none p-1 cursor-pointer"
          />
        </div>
        <div className="flex items-center gap-1.5 bg-slate-955 border border-slate-800 rounded-xl px-3 text-sm">
          <span className="text-slate-450 font-semibold">Ends:</span>
          <input
            type="time"
            defaultValue={endTime}
            onChange={(e) => setEndTime(e.target.value)}
            className="w-full bg-transparent border-none text-slate-200 focus:outline-none p-1 cursor-pointer"
          />
        </div>
        <div className="flex items-center bg-slate-955 border border-slate-800 rounded-xl px-3.5 text-sm gap-2">
          <span className="text-slate-455 font-semibold whitespace-nowrap">Duration:</span>
          <input
            type="number"
            value={duration}
            onChange={(e) => setDuration(Number(e.target.value) || 0)}
            className="w-full bg-transparent border-none text-slate-200 focus:outline-none p-1"
          />
          <span className="text-slate-405 text-xs font-semibold">min</span>
        </div>
        <div className="flex items-center bg-slate-955 border border-slate-800 rounded-xl px-3.5 text-sm gap-2">
          <span className="text-slate-455 font-semibold whitespace-nowrap">Weight:</span>
          <input
            type="number"
            value={weight}
            onChange={(e) => setWeight(Number(e.target.value) || 0)}
            className="w-full bg-transparent border-none text-slate-200 focus:outline-none p-1"
          />
        </div>
      </div>
      <div className="flex items-center justify-end gap-2 pt-2">
        <button
          onClick={onCancel}
          className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-950 hover:bg-slate-900 text-slate-400 border border-slate-850 transition-all cursor-pointer"
        >
          Cancel
        </button>
        <button
          onClick={() => {
            if (title && startTime) {
              const [h, m] = startTime.split(':').map(Number)
              let fixedEnd: number | undefined = undefined
              if (endTime) {
                const [eh, em] = endTime.split(':').map(Number)
                fixedEnd = (eh || 0) * 60 + (em || 0)
              }
              onAdd({
                id: crypto.randomUUID(),
                title,
                durationMinutes: duration,
                startTime: (h || 0) * 60 + (m || 0),
                fixedEndTime: fixedEnd,
                day,
                weight,
              })
            }
          }}
          className="px-4 py-2 rounded-xl text-xs font-bold bg-cyan-500 hover:bg-cyan-600 text-slate-950 shadow-md shadow-cyan-950/40 transition-all active:scale-95 cursor-pointer"
        >
          Add Task
        </button>
      </div>
    </div>
  )
}

function RecoveryQuickPanel({ onClose }: { onClose: () => void }) {
  const { plans, trigger, resolve } = useRecoveryStore()

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center pb-2 border-b border-slate-800">
        <h3 className="text-sm font-bold text-slate-200 flex items-center gap-1.5">
          <ActivityIcon /> Recovery Plans
        </h3>
        <button
          onClick={onClose}
          className="text-xs font-semibold text-slate-450 hover:text-slate-200 px-2 py-1 rounded hover:bg-slate-900 transition-all cursor-pointer"
        >
          Close
        </button>
      </div>

      <div className="space-y-2">
        {plans.map((plan) => (
          <div
            key={plan.id}
            className="flex justify-between items-center p-3 rounded-xl border border-slate-850 bg-slate-950/40 shadow-sm"
          >
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-slate-350">{plan.name}</span>
              {plan.triggered && (
                <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-rose-950/35 text-rose-400 border border-rose-800/30 animate-pulse">
                  Active
                </span>
              )}
            </div>
            
            <div className="flex gap-2">
              {!plan.triggered ? (
                <button
                  onClick={() => trigger(plan.id)}
                  className="px-3 py-1.5 rounded-lg text-xs font-bold bg-rose-950/30 hover:bg-rose-900/30 text-rose-400 border border-rose-800/30 transition-all cursor-pointer"
                >
                  Trigger
                </button>
              ) : (
                <button
                  onClick={() => resolve(plan.id)}
                  className="px-3 py-1.5 rounded-lg text-xs font-bold bg-cyan-950/30 hover:bg-cyan-900/30 text-cyan-400 border border-cyan-800/30 transition-all cursor-pointer"
                >
                  Resolve
                </button>
              )}
            </div>
          </div>
        ))}
        {plans.length === 0 && (
          <p className="text-xs italic text-slate-500 py-2">
            No recovery plans defined. Define one in the Manage tab.
          </p>
        )}
      </div>
    </div>
  )
}

function toTimeStr(mins: number): string {
  const h = Math.floor(mins / 60) % 24
  const m = mins % 60
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`
}

export default Dashboard
