import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { normalizeSidebarSessionSections } from '../../../../../shared/sidebar-sections/session-section-normalization'
import type { SidebarSectionsSlice } from './sidebar-sections-slice-contract'

export function hydrateSidebarSectionsState(
  ui: PersistedUIState
): Pick<SidebarSectionsSlice, 'sidebarSessionSections'> {
  return {
    sidebarSessionSections: normalizeSidebarSessionSections(ui.sidebarSessionSections)
  }
}
