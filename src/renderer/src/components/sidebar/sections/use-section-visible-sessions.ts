import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { AgentDotState } from '@/components/agent/status/AgentStateDot'
import { agentRowDisplayDotState } from '../../../../../shared/agent-row-dot-state'
import { resolveRowProgramStatus } from '@/lib/program-status/agent-row-presentation'
import { resolveSectionVisibleSessions } from '../../../../../shared/sidebar-sections/session-section-selectors'
import type { SessionSection } from '../../../../../shared/sidebar-sections/session-section-types'
import {
  resolveSectionSessionRecord,
  type ResolvedSectionSession
} from './session-section-resolution'

export type SectionVisibleSummary = {
  readonly sessions: readonly ResolvedSectionSession[]
  readonly activeCount: number
  readonly leadState: AgentDotState | null
}

const LEAD_STATE_PRIORITY: readonly AgentDotState[] = [
  'blocked',
  'waiting',
  'working',
  'monitoring',
  'unverifiable'
]

function isActiveDotState(state: AgentDotState): boolean {
  return state === 'working' || state === 'monitoring' || state === 'waiting' || state === 'blocked'
}

function summarizeVisibleSessions(
  sessions: readonly ResolvedSectionSession[]
): SectionVisibleSummary {
  let activeCount = 0
  let leadState: AgentDotState | null = null
  let leadRank = Number.POSITIVE_INFINITY

  for (const session of sessions) {
    if (session.kind !== 'agent') {
      continue
    }
    const { dotStateOverride } = resolveRowProgramStatus(session.row)
    const dotState = dotStateOverride ?? agentRowDisplayDotState(session.row)
    if (isActiveDotState(dotState)) {
      activeCount += 1
    }
    const rank = LEAD_STATE_PRIORITY.indexOf(dotState)
    if (rank !== -1 && rank < leadRank) {
      leadRank = rank
      leadState = dotState
    }
  }

  return { sessions, activeCount, leadState }
}

function sameResolvedSession(a: ResolvedSectionSession, b: ResolvedSectionSession): boolean {
  if (
    a.kind !== b.kind ||
    a.paneKey !== b.paneKey ||
    a.worktreeId !== b.worktreeId ||
    a.tabId !== b.tabId ||
    a.executionHostId !== b.executionHostId
  ) {
    return false
  }
  if (a.kind === 'agent' && b.kind === 'agent') {
    return a.row === b.row
  }
  if (a.kind === 'structured-tab' && b.kind === 'structured-tab') {
    return a.tab === b.tab
  }
  if (a.kind === 'terminal-tab' && b.kind === 'terminal-tab') {
    return a.tab === b.tab
  }
  return false
}

function sameSummary(a: SectionVisibleSummary | null, b: SectionVisibleSummary): boolean {
  if (!a || a.activeCount !== b.activeCount || a.leadState !== b.leadState) {
    return false
  }
  if (a.sessions.length !== b.sessions.length) {
    return false
  }
  for (let i = 0; i < a.sessions.length; i += 1) {
    if (!sameResolvedSession(a.sessions[i], b.sessions[i])) {
      return false
    }
  }
  return true
}

function createSectionVisibleSummaryReader(section: SessionSection) {
  let cached: SectionVisibleSummary | null = null
  return (state: AppState): SectionVisibleSummary => {
    const visible = resolveSectionVisibleSessions(section, (sessionId) =>
      resolveSectionSessionRecord(state, sessionId)
    )
    const next = summarizeVisibleSessions(visible)
    if (sameSummary(cached, next)) {
      return cached!
    }
    cached = next
    return next
  }
}

function subscribeSectionVisibleSessions(
  sectionIds: readonly string[],
  listener: () => void
): () => void {
  if (sectionIds.length === 0) {
    return () => {}
  }
  const projection = useAppStore.getState().agentStatusByPaneKey.projection
  const unsubscribers = sectionIds.map((sessionId) =>
    projection.subscribe(`row\0${sessionId}`, listener)
  )
  let prevUnified = useAppStore.getState().unifiedTabsByWorktree
  let prevTabs = useAppStore.getState().tabsByWorktree
  let prevProjection = projection
  const unsubStore = useAppStore.subscribe((state) => {
    if (
      state.unifiedTabsByWorktree !== prevUnified ||
      state.tabsByWorktree !== prevTabs ||
      state.agentStatusByPaneKey.projection !== prevProjection
    ) {
      prevUnified = state.unifiedTabsByWorktree
      prevTabs = state.tabsByWorktree
      prevProjection = state.agentStatusByPaneKey.projection
      listener()
    }
  })
  return () => {
    unsubStore()
    for (const unsub of unsubscribers) {
      unsub()
    }
  }
}

/** Resolve live/open sessions in a section without removing offline or closed session IDs. */
export function useSectionVisibleSessions(section: SessionSection): SectionVisibleSummary {
  const sectionIds = section.sessionIds
  const readSummary = useMemo(() => createSectionVisibleSummaryReader(section), [section])

  const subscribe = useCallback(
    (listener: () => void) => subscribeSectionVisibleSessions(sectionIds, listener),
    [sectionIds]
  )

  const getSnapshot = useCallback(() => readSummary(useAppStore.getState()), [readSummary])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
