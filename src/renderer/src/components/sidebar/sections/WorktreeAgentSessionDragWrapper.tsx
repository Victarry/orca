import React from 'react'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import { clearSidebarSectionDrag, startSessionDrag } from './session-section-drag-state'
import { SESSION_PANE_KEY_ATTR } from './SessionSectionMoveMenuItems'

type WorktreeAgentSessionDragWrapperProps = {
  row: DashboardAgentRow
  children: React.ReactNode
}

export function WorktreeAgentSessionDragWrapper({
  row,
  children
}: WorktreeAgentSessionDragWrapperProps): React.JSX.Element {
  if (row.rowSource === 'subagent') {
    return <>{children}</>
  }
  return (
    <div
      {...{ [SESSION_PANE_KEY_ATTR]: row.paneKey }}
      draggable
      onDragStart={(event) => {
        event.stopPropagation()
        startSessionDrag(event.dataTransfer, row.paneKey, null)
      }}
      onDragEnd={clearSidebarSectionDrag}
    >
      {children}
    </div>
  )
}
