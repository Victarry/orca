// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { EMPTY_SIDEBAR_SESSION_SECTIONS } from '../../../../../shared/sidebar-sections/session-section-normalization'
import { filterUnassignedSessionIds } from '../../../../../shared/sidebar-sections/session-section-selectors'
import { SIDEBAR_SESSION_SECTIONS_GROUP_KEY } from '../../../../../shared/sidebar-sections/session-section-types'
import { structuredAgentSessionPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  clearWorktreeAgentExpansionStateForTests,
  seedWorktreeAgentExpansionStateForTests
} from '../workspace-card/activity/worktree-card-agents-expansion-state'
import WorktreeCard from '../workspace-card/surface/WorktreeCard'
import Sidebar from '../index'
import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import { PROJECTS_SECTION_GROUP_KEY } from '../../../../../shared/sidebar-list/sections/group-keys'
import { startSessionDrag } from './session-section-drag-state'
import { SidebarSessionSectionsPanel } from './SidebarSessionSectionsPanel'
import { SidebarSessionSectionDialogs } from './SidebarSessionSectionDialogs'

const PANE_LOCAL = 'tab-local-1:11111111-1111-4111-a111-111111111111'
const PANE_REMOTE = 'tab-remote-1:22222222-2222-4222-a222-222222222222'
const PANE_OFFLINE = 'tab-remote-offline:33333333-3333-4333-a333-333333333333'

const declineConfirmation = async (): Promise<boolean> => false

function makeDevEnvironment(): PublicKnownRuntimeEnvironment {
  return {
    id: 'env-dev',
    name: 'dev',
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: 'rt-dev',
    endpoints: [
      {
        id: 'ep-dev',
        kind: 'websocket',
        label: 'dev',
        endpoint: 'ws://127.0.0.1:4242'
      }
    ],
    preferredEndpointId: 'ep-dev'
  }
}

describe('SidebarSessionSectionsPanel and dialogs', () => {
  const uiSetSpy = vi.fn().mockResolvedValue(undefined)

  beforeEach(() => {
    uiSetSpy.mockClear()
    Object.defineProperty(window, 'api', {
      configurable: true,
      writable: true,
      value: {
        ui: {
          set: uiSetSpy,
          onSettingsChanged: () => () => {}
        },
        mobile: {
          listDevices: vi.fn().mockResolvedValue({ ok: true, devices: [] }),
          onDevicesChanged: () => () => {}
        },
        runtime: {
          call: vi.fn().mockResolvedValue({ ok: true, result: { bots: [], groups: [] } }),
          onEvent: () => () => {}
        }
      }
    })
    const localRepo: Repo = {
      ...TEST_REPO,
      id: 'repo-local',
      displayName: 'Cowork',
      path: '/tmp/Cowork'
    }
    const devRepo: Repo = {
      ...TEST_REPO,
      id: 'repo-dev',
      displayName: 'agentic-rl-dev',
      path: '/tmp/agentic-rl-dev',
      executionHostId: 'runtime:env-dev'
    }
    const localWt = makeWorktree({
      id: 'wt-local',
      repoId: 'repo-local',
      displayName: 'main',
      branch: 'main'
    })
    const devWt = makeWorktree({
      id: 'wt-dev',
      repoId: 'repo-dev',
      displayName: 'main',
      branch: 'main',
      hostId: 'runtime:env-dev'
    })

    useAppStore.setState({
      sidebarSessionSections: EMPTY_SIDEBAR_SESSION_SECTIONS,
      sidebarSessionSectionDialog: null,
      collapsedGroups: new Set(),
      agentStatusByPaneKey: acceptedAgentStatuses(),
      repos: [localRepo, devRepo],
      worktreesByRepo: {
        'repo-local': [localWt],
        'repo-dev': [devWt]
      },
      runtimeEnvironments: [makeDevEnvironment()],
      tabsByWorktree: {
        'wt-local': [
          {
            id: 'tab-local-1',
            ptyId: 'pty-local-1',
            worktreeId: 'wt-local',
            title: 'Local RL Analysis',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1000
          }
        ],
        'wt-dev': [
          {
            id: 'tab-remote-1',
            ptyId: 'pty-remote-1',
            worktreeId: 'wt-dev',
            title: 'Remote Training Job',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 2000
          }
        ]
      },
      unifiedTabsByWorktree: {}
    })
  })

  afterEach(() => {
    cleanup()
    clearWorktreeAgentExpansionStateForTests()
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('shows a visible collapsible Sections header and empty-state guidance when 0 sections exist', () => {
    const { container } = render(
      <TooltipProvider>
        <SidebarSessionSectionsPanel />
      </TooltipProvider>
    )

    const panel = container.querySelector('[data-sidebar-session-sections]')
    expect(panel).not.toBeNull()
    expect(screen.getByText('Sections')).toBeTruthy()
    expect(container.querySelector('[data-sidebar-session-sections-empty]')).not.toBeNull()
    expect(
      screen.getByText('Click + to create a section, or right-click or drag any session here.')
    ).toBeTruthy()

    // Collapsing hides the empty-state body while keeping the header bar visible and persisted.
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sections' }))
    expect(container.querySelector('[data-sidebar-session-sections-empty]')).toBeNull()
    expect(useAppStore.getState().collapsedGroups.has(SIDEBAR_SESSION_SECTIONS_GROUP_KEY)).toBe(
      true
    )

    // Clicking the header + button auto-expands the panel and opens inline creation.
    fireEvent.click(container.querySelector('[data-sidebar-session-sections-add]')!)
    expect(useAppStore.getState().collapsedGroups.has(SIDEBAR_SESSION_SECTIONS_GROUP_KEY)).toBe(
      false
    )
    const input = screen.getByPlaceholderText('Section name…')
    fireEvent.change(input, { target: { value: 'First Topic' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(useAppStore.getState().sidebarSessionSections.sections.map((s) => s.name)).toEqual([
      'First Topic'
    ])
  })

  it('opens the create-section dialog when a session is dropped onto the empty Sections panel', () => {
    const { container } = render(
      <TooltipProvider>
        <SidebarSessionSectionsPanel />
      </TooltipProvider>
    )
    const panel = container.querySelector('[data-sidebar-session-sections]')!
    startSessionDrag(null, PANE_LOCAL, null)
    fireEvent.dragOver(panel, { dataTransfer: { dropEffect: 'move', types: [] } })
    fireEvent.drop(panel, { dataTransfer: { getData: () => '' } })

    expect(useAppStore.getState().sidebarSessionSectionDialog).toEqual({
      mode: 'create',
      pendingSessionIds: [PANE_LOCAL]
    })
  })

  it('renders cross-worktree/cross-host sessions, skips offline ghost rows, and toggles collapse', () => {
    useAppStore.setState({
      sidebarSessionSections: {
        sections: [
          {
            id: 'sec-cross',
            name: 'Mixed Research',
            sessionIds: [PANE_LOCAL, PANE_OFFLINE, PANE_REMOTE]
          }
        ]
      }
    })

    const { container } = render(
      <TooltipProvider>
        <SidebarSessionSectionsPanel />
      </TooltipProvider>
    )

    expect(screen.getByText('Mixed Research')).toBeTruthy()
    expect(screen.getByText('Local RL Analysis')).toBeTruthy()
    expect(screen.getByText('Remote Training Job')).toBeTruthy()
    expect(screen.getByText('Cowork / main')).toBeTruthy()
    expect(screen.getByText('agentic-rl-dev / main')).toBeTruthy()
    expect(screen.getByText('dev')).toBeTruthy()

    // Only the 2 online sessions render; the offline remote ID produces no ghost row and stays saved.
    const rows = container.querySelectorAll('[data-session-section-row]')
    expect(rows).toHaveLength(2)
    expect(useAppStore.getState().sidebarSessionSections.sections[0].sessionIds).toEqual([
      PANE_LOCAL,
      PANE_OFFLINE,
      PANE_REMOTE
    ])

    // Collapsing hides the rows and persists collapsed state.
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Mixed Research' }))
    expect(container.querySelectorAll('[data-session-section-row]')).toHaveLength(0)
    expect(useAppStore.getState().sidebarSessionSections.sections[0].collapsed).toBe(true)

    // Inline quick-create adds a new section on Enter.
    fireEvent.click(container.querySelector('[data-sidebar-session-sections-add]')!)
    const input = screen.getByPlaceholderText('Section name…')
    fireEvent.change(input, { target: { value: 'Daily Triage' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(
      useAppStore.getState().sidebarSessionSections.sections.map((section) => section.name)
    ).toEqual(['Mixed Research', 'Daily Triage'])
  })

  it('creates a section with pending sessions, unfolds a collapsed panel, and deletes non-destructively', () => {
    useAppStore.setState({
      collapsedGroups: new Set([SIDEBAR_SESSION_SECTIONS_GROUP_KEY]),
      sidebarSessionSectionDialog: {
        mode: 'create',
        pendingSessionIds: [PANE_LOCAL]
      }
    })

    render(
      <TooltipProvider>
        <SidebarSessionSectionDialogs />
      </TooltipProvider>
    )

    const nameInput = screen.getByLabelText('Section name')
    fireEvent.change(nameInput, { target: { value: 'Deep Dive' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))

    expect(useAppStore.getState().collapsedGroups.has(SIDEBAR_SESSION_SECTIONS_GROUP_KEY)).toBe(
      false
    )
    const sectionsAfterCreate = useAppStore.getState().sidebarSessionSections.sections
    expect(sectionsAfterCreate).toHaveLength(1)
    expect(sectionsAfterCreate[0].name).toBe('Deep Dive')
    expect(sectionsAfterCreate[0].sessionIds).toEqual([PANE_LOCAL])
    expect(
      filterUnassignedSessionIds(useAppStore.getState().sidebarSessionSections, [
        PANE_LOCAL,
        PANE_REMOTE
      ])
    ).toEqual([PANE_REMOTE])

    // Open delete confirmation dialog and confirm deletion.
    act(() => {
      useAppStore.getState().openSidebarSessionSectionDialog({
        mode: 'delete',
        sectionId: sectionsAfterCreate[0].id
      })
    })

    expect(
      screen.getByText(/Sessions in this section will remain open and return to their workspaces/i)
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))

    expect(useAppStore.getState().sidebarSessionSections.sections).toEqual([])
    expect(
      filterUnassignedSessionIds(useAppStore.getState().sidebarSessionSections, [
        PANE_LOCAL,
        PANE_REMOTE
      ])
    ).toEqual([PANE_LOCAL, PANE_REMOTE])
    // Original tab remains open untouched.
    expect(useAppStore.getState().tabsByWorktree['wt-local']).toHaveLength(1)
  })

  it('exposes Move to section and drag on a worktree agent row even when 0 sections exist, and hides assigned rows from the card', () => {
    const worktree = makeWorktree({ id: `${TEST_REPO.id}::/multi`, repoId: TEST_REPO.id })
    const tabA: Tab = {
      id: 'agent-tab-a',
      entityId: 'aaaaaaaa-1111-4111-8111-111111111111',
      contentType: 'agent-session',
      agentSessionAgent: 'codex',
      worktreeId: worktree.id,
      groupId: 'group',
      executionHostId: 'local',
      label: 'Chat A',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
    const tabB: Tab = {
      id: 'agent-tab-b',
      entityId: 'bbbbbbbb-2222-4222-8222-222222222222',
      contentType: 'agent-session',
      agentSessionAgent: 'claude',
      worktreeId: worktree.id,
      groupId: 'group',
      executionHostId: 'local',
      label: 'Chat B',
      customLabel: null,
      color: null,
      sortOrder: 1,
      createdAt: 2
    }
    const paneKeyA = structuredAgentSessionPaneKey(tabA.id, tabA.entityId)
    const paneKeyB = structuredAgentSessionPaneKey(tabB.id, tabB.entityId)
    seedWorktreeAgentExpansionStateForTests(worktree.id, {
      expandedLineageParents: new Set(),
      expandedIdleChildGroups: new Set(),
      compactRootListExpanded: true
    })
    useAppStore.setState({
      repos: [TEST_REPO],
      worktreesByRepo: { [TEST_REPO.id]: [worktree] },
      agentActivityDisplayMode: 'compact',
      unifiedTabsByWorktree: { [worktree.id]: [tabA, tabB] },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [
          paneKeyA,
          {
            paneKey: paneKeyA,
            worktreeId: worktree.id,
            agentType: 'codex',
            state: 'working',
            prompt: 'Session Alpha',
            updatedAt: 1,
            stateStartedAt: 1,
            stateHistory: []
          }
        ],
        [
          paneKeyB,
          {
            paneKey: paneKeyB,
            worktreeId: worktree.id,
            agentType: 'claude',
            state: 'working',
            prompt: 'Session Beta',
            updatedAt: 2,
            stateStartedAt: 2,
            stateHistory: []
          }
        ]
      ])
    })

    const { container } = render(
      <ConfirmationDialogContext.Provider value={declineConfirmation}>
        <TooltipProvider>
          <SidebarSessionSectionsPanel />
          <WorktreeCard worktree={worktree} repo={TEST_REPO} isActive nativeDragEnabled={false} />
        </TooltipProvider>
      </ConfirmationDialogContext.Provider>
    )

    const agentRows = container.querySelectorAll('[data-session-pane-key]')
    expect(agentRows).toHaveLength(2)
    expect(agentRows[0].getAttribute('draggable')).toBe('true')
    fireEvent.contextMenu(agentRows[0].querySelector('.agent-disclosure-row span')!)
    const menu = within(screen.getByRole('menu'))
    expect(menu.getByRole('menuitem', { name: 'Move to section' })).toBeTruthy()

    // Assigning only session A moves it into the custom section while leaving session B on the worktree card.
    act(() => {
      useAppStore.getState().createSidebarSessionSection('Focus', [paneKeyA])
    })

    expect(container.querySelectorAll('[data-session-section-row]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-session-pane-key]')).toHaveLength(1)
    expect(
      container.querySelector('[data-session-pane-key]')?.getAttribute('data-session-pane-key')
    ).toBe(paneKeyB)
  })

  it('keeps Sections visible inside Sidebar across Projects, Workspaces, Activity (agents), and collapsed Projects states', () => {
    const scrollOffsetRef = { current: 0 }
    const scrollAnchorRef: { current: VirtualizedScrollAnchor } = { current: null }
    useAppStore.setState({
      sidebarOpen: true,
      sidebarBody: 'workspaces',
      groupBy: 'repo',
      collapsedGroups: new Set()
    })

    const { container } = render(
      <ConfirmationDialogContext.Provider value={declineConfirmation}>
        <Sidebar
          worktreeScrollOffsetRef={scrollOffsetRef}
          worktreeScrollAnchorRef={scrollAnchorRef}
        />
      </ConfirmationDialogContext.Provider>
    )

    expect(container.querySelector('[data-sidebar-session-sections]')).not.toBeNull()
    expect(container.querySelector('[data-sidebar-session-sections-empty]')).not.toBeNull()

    // Switching to flat Workspaces mode keeps Sections visible.
    act(() => {
      useAppStore.setState({ groupBy: 'none' })
    })
    expect(container.querySelector('[data-sidebar-session-sections]')).not.toBeNull()

    // Switching to Activity (agents) sidebar view keeps Sections visible.
    act(() => {
      useAppStore.setState({ sidebarBody: 'agents' })
    })
    expect(container.querySelector('[data-sidebar-session-sections]')).not.toBeNull()

    // Collapsing the Projects section keeps Sections visible.
    act(() => {
      useAppStore.setState({
        sidebarBody: 'workspaces',
        collapsedGroups: new Set([PROJECTS_SECTION_GROUP_KEY])
      })
    })
    expect(container.querySelector('[data-sidebar-session-sections]')).not.toBeNull()
  })
})
