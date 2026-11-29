import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { hydrateSidebarSectionsState } from './sidebar-sections-hydration'
import { getDefaultPersistedState } from '../../../../../shared/orca-profiles/constants'
import { normalizeLoadedUiState } from '../../../../../main/persistence/loading-store/profile-loading/normalize-loaded-ui-state'
import { getPersistedUI } from '../../../../../main/persistence/applying-settings/ui-state-read'
import { updatePersistedUI } from '../../../../../main/persistence/applying-settings/ui-state-update'

const SESSION_A = 'structured-agent-session-a:aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'
const SESSION_B = 'structured-agent-session-b:bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb'
const SESSION_DEV_OFFLINE = 'structured-agent-session-dev:cccccccc-cccc-4ccc-accc-cccccccccccc'

describe('createSidebarSectionsSlice and main-process persistence round-trip', () => {
  const uiSetSpy = vi.fn().mockResolvedValue(undefined)

  beforeEach(() => {
    uiSetSpy.mockClear()
    vi.stubGlobal('window', {
      api: {
        ui: {
          set: uiSetSpy
        }
      }
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('persists mutations via window.api.ui.set and supports section lifecycle actions', () => {
    const store = createTestStore()

    const sec1 = store.getState().createSidebarSessionSection('Topic A', [SESSION_A])
    expect(sec1).not.toBeNull()
    expect(store.getState().sidebarSessionSections.sections).toHaveLength(1)
    expect(uiSetSpy).toHaveBeenLastCalledWith({
      sidebarSessionSections: {
        sections: [{ id: sec1!.id, name: 'Topic A', sessionIds: [SESSION_A] }]
      }
    })

    const sec2 = store.getState().createSidebarSessionSection('Topic B')
    expect(sec2).not.toBeNull()

    store.getState().assignSessionToSidebarSection(SESSION_B, sec2!.id)
    store.getState().renameSidebarSessionSection(sec1!.id, 'Topic A Renamed')
    store.getState().toggleSidebarSessionSectionCollapsed(sec1!.id)
    store.getState().moveSidebarSessionSectionByDelta(sec2!.id, -1)

    expect(store.getState().sidebarSessionSections.sections).toEqual([
      { id: sec2!.id, name: 'Topic B', sessionIds: [SESSION_B] },
      { id: sec1!.id, name: 'Topic A Renamed', collapsed: true, sessionIds: [SESSION_A] }
    ])

    store.getState().removeSessionFromSidebarSection(SESSION_B)
    expect(store.getState().sidebarSessionSections.sections[0].sessionIds).toEqual([])

    store.getState().deleteSidebarSessionSection(sec1!.id)
    expect(store.getState().sidebarSessionSections.sections.map((s) => s.id)).toEqual([sec2!.id])
  })

  it('round-trips sections and offline session IDs through main UI persistence and renderer hydration', () => {
    const state = getDefaultPersistedState('/tmp/home')
    const scheduleSave = vi.fn()
    const notifyUIChanged = vi.fn()

    updatePersistedUI(
      {
        state,
        removeRetainedBlob: vi.fn(),
        setActiveView: () => false,
        getUI: () => getPersistedUI(state, state.ui.activeView),
        scheduleSave,
        notifyUIChanged
      },
      {
        sidebarSessionSections: {
          sections: [
            {
              id: 'sec-1',
              name: '  Cross-Host Work  ',
              collapsed: true,
              sessionIds: [SESSION_A, SESSION_DEV_OFFLINE]
            }
          ]
        }
      }
    )

    expect(scheduleSave).toHaveBeenCalledTimes(1)
    expect(notifyUIChanged).toHaveBeenCalledTimes(1)

    const loadedUi = normalizeLoadedUiState(
      state,
      getDefaultPersistedState('/tmp/home'),
      state.onboarding,
      false,
      false,
      vi.fn()
    )
    const readUi = getPersistedUI({ ...state, ui: loadedUi }, loadedUi.activeView)
    const hydrated = hydrateSidebarSectionsState(readUi)

    expect(hydrated.sidebarSessionSections).toEqual({
      sections: [
        {
          id: 'sec-1',
          name: 'Cross-Host Work',
          collapsed: true,
          sessionIds: [SESSION_A, SESSION_DEV_OFFLINE]
        }
      ]
    })
  })
})
