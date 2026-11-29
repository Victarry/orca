import React from 'react'
import { useAppStore } from '@/store'
import type { NativeChatTabSession } from '@/components/tab-bar/session-actions/tab-session-history-switch'
import { resolveTerminalTabPrimaryPaneKey } from './session-section-resolution'
import { SessionSectionMoveMenuItems } from './SessionSectionMoveMenuItems'

type TabSessionSectionMenuItemsProps = {
  tabId: string
  open: boolean
  nativeChat?: NativeChatTabSession
}

export function TabSessionSectionMenuItems({
  tabId,
  open,
  nativeChat
}: TabSessionSectionMenuItemsProps): React.JSX.Element | null {
  const paneKey = useAppStore((state) =>
    open ? resolveTerminalTabPrimaryPaneKey(state, tabId, nativeChat?.sessionId) : null
  )
  if (!open || !paneKey) {
    return null
  }
  return <SessionSectionMoveMenuItems sessionIds={[paneKey]} leadingSeparator />
}
