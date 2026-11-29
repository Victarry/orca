import { describe, expect, it } from 'vitest'
import {
  areSidebarSessionSectionsEqual,
  EMPTY_SIDEBAR_SESSION_SECTIONS,
  normalizeSidebarSessionSections,
  sanitizeSessionSectionName
} from './session-section-normalization'
import {
  createSessionSection,
  deleteSessionSection,
  moveSessionSectionByDelta,
  moveSessionSectionToIndex,
  renameSessionSection,
  reorderSessionSections,
  setSessionSectionCollapsed,
  toggleSessionSectionCollapsed
} from './session-section-mutations'
import {
  assignSessionsToSection,
  assignSessionToSection,
  removeSessionFromSection,
  removeSessionsFromSections,
  reorderSessionInSection
} from './session-section-assignments'
import {
  buildSectionIdBySessionId,
  filterUnassignedSessionIds,
  getSessionSectionId,
  isSessionAssignedToSection,
  resolveSectionVisibleSessions
} from './session-section-selectors'
import { SidebarSessionSectionsSchema } from './session-section-schema'

const PANE_LOCAL_WT1_A = 'structured-agent-session-111:11111111-1111-4111-a111-111111111111'
const PANE_LOCAL_WT1_B = 'structured-agent-session-222:22222222-2222-4222-a222-222222222222'
const PANE_LOCAL_WT1_C = 'tab-local-3:33333333-3333-4333-a333-333333333333'
const PANE_REMOTE_DEV_A = 'structured-agent-session-dev-1:44444444-4444-4444-a444-444444444444'
const PANE_REMOTE_DEV_OFFLINE =
  'structured-agent-session-dev-2:55555555-5555-4555-a555-555555555555'

describe('sidebar session sections domain', () => {
  it('supports create, rename, collapse, reorder, and non-destructive delete', () => {
    const first = createSessionSection(EMPTY_SIDEBAR_SESSION_SECTIONS, {
      id: 'sec-1',
      name: '  RL Training \n '
    })
    expect(first).not.toBeNull()
    expect(first!.section.name).toBe('RL Training')

    // Rejects blank names and duplicate IDs.
    expect(createSessionSection(first!.state, { id: 'sec-blank', name: '   \t\n ' })).toBeNull()
    expect(createSessionSection(first!.state, { id: 'sec-1', name: 'Duplicate' })).toBeNull()

    const second = createSessionSection(first!.state, {
      id: 'sec-2',
      name: 'Infra Fixes',
      initialSessionIds: [PANE_LOCAL_WT1_A]
    })!
    const third = createSessionSection(second.state, {
      id: 'sec-3',
      name: 'Code Reviews'
    })!

    // Rename trims and ignores empty input.
    let state = renameSessionSection(third.state, 'sec-1', '  RL Training v2  ')
    expect(state.sections[0].name).toBe('RL Training v2')
    expect(renameSessionSection(state, 'sec-1', '   ')).toBe(state)

    // Toggle and explicit collapse.
    state = toggleSessionSectionCollapsed(state, 'sec-1')
    expect(state.sections[0].collapsed).toBe(true)
    state = toggleSessionSectionCollapsed(state, 'sec-1')
    expect(state.sections[0].collapsed).toBeUndefined()
    state = setSessionSectionCollapsed(state, 'sec-2', true)
    expect(state.sections[1].collapsed).toBe(true)

    // Reorder by delta, index, and explicit order.
    state = moveSessionSectionByDelta(state, 'sec-3', -1)
    expect(state.sections.map((s) => s.id)).toEqual(['sec-1', 'sec-3', 'sec-2'])
    state = moveSessionSectionToIndex(state, 'sec-2', 0)
    expect(state.sections.map((s) => s.id)).toEqual(['sec-2', 'sec-1', 'sec-3'])
    state = reorderSessionSections(state, ['sec-1', 'sec-2', 'sec-3'])
    expect(state.sections.map((s) => s.id)).toEqual(['sec-1', 'sec-2', 'sec-3'])

    // Delete section unassigns its sessions without losing other sections.
    expect(isSessionAssignedToSection(state, PANE_LOCAL_WT1_A)).toBe(true)
    const afterDelete = deleteSessionSection(state, 'sec-2')
    expect(afterDelete.sections.map((s) => s.id)).toEqual(['sec-1', 'sec-3'])
    expect(isSessionAssignedToSection(afterDelete, PANE_LOCAL_WT1_A)).toBe(false)
    expect(filterUnassignedSessionIds(afterDelete, [PANE_LOCAL_WT1_A, PANE_LOCAL_WT1_B])).toEqual([
      PANE_LOCAL_WT1_A,
      PANE_LOCAL_WT1_B
    ])
  })

  it('splits same-worktree sessions into different sections and merges cross-worktree/remote sessions into one section', () => {
    let state = createSessionSection(EMPTY_SIDEBAR_SESSION_SECTIONS, {
      id: 'sec-rl',
      name: 'RL Runs'
    })!.state
    state = createSessionSection(state, {
      id: 'sec-infra',
      name: 'Infra'
    })!.state

    // Two sessions from the same worktree go to different sections; a third stays unassigned.
    state = assignSessionToSection(state, PANE_LOCAL_WT1_A, 'sec-rl')
    state = assignSessionToSection(state, PANE_LOCAL_WT1_B, 'sec-infra')
    // Remote dev session joins the same section as local session A.
    state = assignSessionToSection(state, PANE_REMOTE_DEV_A, 'sec-rl')

    expect(state.sections[0].sessionIds).toEqual([PANE_LOCAL_WT1_A, PANE_REMOTE_DEV_A])
    expect(state.sections[1].sessionIds).toEqual([PANE_LOCAL_WT1_B])
    expect(getSessionSectionId(state, PANE_LOCAL_WT1_A)).toBe('sec-rl')
    expect(getSessionSectionId(state, PANE_REMOTE_DEV_A)).toBe('sec-rl')
    expect(getSessionSectionId(state, PANE_LOCAL_WT1_B)).toBe('sec-infra')
    expect(getSessionSectionId(state, PANE_LOCAL_WT1_C)).toBeNull()

    // Worktree dedupe hides assigned sessions A & B while keeping unassigned C.
    expect(
      filterUnassignedSessionIds(state, [PANE_LOCAL_WT1_A, PANE_LOCAL_WT1_B, PANE_LOCAL_WT1_C])
    ).toEqual([PANE_LOCAL_WT1_C])

    // Reorder within section.
    state = reorderSessionInSection(state, 'sec-rl', PANE_REMOTE_DEV_A, 0)
    expect(state.sections[0].sessionIds).toEqual([PANE_REMOTE_DEV_A, PANE_LOCAL_WT1_A])

    // Moving a session across sections removes it from the previous section atomically.
    state = assignSessionToSection(state, PANE_LOCAL_WT1_B, 'sec-rl', 1)
    expect(state.sections[0].sessionIds).toEqual([
      PANE_REMOTE_DEV_A,
      PANE_LOCAL_WT1_B,
      PANE_LOCAL_WT1_A
    ])
    expect(state.sections[1].sessionIds).toEqual([])

    // Removing restores it immediately to the unassigned worktree list.
    state = removeSessionFromSection(state, PANE_LOCAL_WT1_B)
    expect(
      filterUnassignedSessionIds(state, [PANE_LOCAL_WT1_A, PANE_LOCAL_WT1_B, PANE_LOCAL_WT1_C])
    ).toEqual([PANE_LOCAL_WT1_B, PANE_LOCAL_WT1_C])

    // Bulk assign and bulk remove.
    state = assignSessionsToSection(state, [PANE_LOCAL_WT1_B, PANE_LOCAL_WT1_C], 'sec-infra')
    expect(state.sections[1].sessionIds).toEqual([PANE_LOCAL_WT1_B, PANE_LOCAL_WT1_C])
    state = removeSessionsFromSections(state, [PANE_LOCAL_WT1_B, PANE_LOCAL_WT1_C])
    expect(state.sections[1].sessionIds).toEqual([])
  })

  it('preserves offline/missing session IDs without rendering ghost rows and restores them on reconnect', () => {
    const state = createSessionSection(EMPTY_SIDEBAR_SESSION_SECTIONS, {
      id: 'sec-mixed',
      name: 'Mixed Hosts',
      initialSessionIds: [PANE_LOCAL_WT1_A, PANE_REMOTE_DEV_OFFLINE, PANE_REMOTE_DEV_A]
    })!.state

    // Normalization round-trip keeps offline remote IDs untouched.
    const serialized = JSON.parse(JSON.stringify(state))
    const parsedSchema = SidebarSessionSectionsSchema.parse(serialized)
    const normalized = normalizeSidebarSessionSections(parsedSchema)
    expect(areSidebarSessionSectionsEqual(state, normalized)).toBe(true)
    expect(normalized.sections[0].sessionIds).toEqual([
      PANE_LOCAL_WT1_A,
      PANE_REMOTE_DEV_OFFLINE,
      PANE_REMOTE_DEV_A
    ])

    // While dev is offline, only local session resolves (no ghost rows).
    const liveSessions = new Map<string, { id: string; host: string }>([
      [PANE_LOCAL_WT1_A, { id: PANE_LOCAL_WT1_A, host: 'local' }]
    ])
    expect(
      resolveSectionVisibleSessions(normalized.sections[0], (id) => liveSessions.get(id))
    ).toEqual([{ id: PANE_LOCAL_WT1_A, host: 'local' }])

    // Once dev reconnects, remote sessions automatically reappear in saved order.
    liveSessions.set(PANE_REMOTE_DEV_OFFLINE, { id: PANE_REMOTE_DEV_OFFLINE, host: 'dev' })
    liveSessions.set(PANE_REMOTE_DEV_A, { id: PANE_REMOTE_DEV_A, host: 'dev' })
    expect(
      resolveSectionVisibleSessions(normalized.sections[0], (id) => liveSessions.get(id)).map(
        (item) => item.id
      )
    ).toEqual([PANE_LOCAL_WT1_A, PANE_REMOTE_DEV_OFFLINE, PANE_REMOTE_DEV_A])
  })

  it('normalizes corrupt persisted data and preserves array identity when nothing is assigned', () => {
    const normalized = normalizeSidebarSessionSections({
      sections: [
        null,
        { id: '', name: 'Missing ID', sessionIds: [PANE_LOCAL_WT1_A] },
        { id: 'sec-a', name: '   ', sessionIds: [PANE_LOCAL_WT1_A] },
        {
          id: 'sec-1',
          name: 'First\t\nSection',
          collapsed: false,
          sessionIds: [PANE_LOCAL_WT1_A, PANE_LOCAL_WT1_A, '', 123]
        },
        {
          id: 'sec-1',
          name: 'Duplicate ID ignored',
          sessionIds: [PANE_LOCAL_WT1_B]
        },
        {
          id: 'sec-2',
          name: 'Second',
          collapsed: true,
          sessionIds: [PANE_LOCAL_WT1_A, PANE_LOCAL_WT1_B]
        }
      ]
    })

    expect(normalized).toEqual({
      sections: [
        { id: 'sec-1', name: 'First Section', sessionIds: [PANE_LOCAL_WT1_A] },
        { id: 'sec-2', name: 'Second', collapsed: true, sessionIds: [PANE_LOCAL_WT1_B] }
      ]
    })
    expect(buildSectionIdBySessionId(normalized).get(PANE_LOCAL_WT1_A)).toBe('sec-1')
    expect(sanitizeSessionSectionName('a'.repeat(120)).length).toBe(80)

    const unassignedList = [PANE_LOCAL_WT1_C]
    expect(filterUnassignedSessionIds(normalized, unassignedList)).toBe(unassignedList)
    expect(filterUnassignedSessionIds(EMPTY_SIDEBAR_SESSION_SECTIONS, unassignedList)).toBe(
      unassignedList
    )
  })
})
