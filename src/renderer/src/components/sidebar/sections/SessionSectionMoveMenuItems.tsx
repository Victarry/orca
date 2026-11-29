import React from 'react'
import { Check, FolderInput, FolderMinus, Plus } from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { getSessionSectionId } from '../../../../../shared/sidebar-sections/session-section-selectors'

export const SESSION_PANE_KEY_ATTR = 'data-session-pane-key'

export function readSessionPaneKeyFromTarget(target: EventTarget | null): string | null {
  const element =
    target instanceof Element ? target : target instanceof Node ? target.parentElement : null
  const host = element?.closest(`[${SESSION_PANE_KEY_ATTR}]`) ?? null
  return host?.getAttribute(SESSION_PANE_KEY_ATTR) ?? null
}

type SessionSectionMoveMenuItemsProps = {
  sessionIds: readonly string[]
  leadingSeparator?: boolean
}

function useSessionSectionMoveModel(sessionIds: readonly string[]) {
  const sidebarSessionSections = useAppStore((s) => s.sidebarSessionSections)
  const assignSessionToSidebarSection = useAppStore((s) => s.assignSessionToSidebarSection)
  const assignSessionsToSidebarSection = useAppStore((s) => s.assignSessionsToSidebarSection)
  const removeSessionFromSidebarSection = useAppStore((s) => s.removeSessionFromSidebarSection)
  const removeSessionsFromSidebarSections = useAppStore((s) => s.removeSessionsFromSidebarSections)
  const openSidebarSessionSectionDialog = useAppStore((s) => s.openSidebarSessionSectionDialog)

  const sections = sidebarSessionSections.sections
  const singleSessionId = sessionIds.length === 1 ? sessionIds[0] : null
  const currentSectionId = singleSessionId
    ? getSessionSectionId(sidebarSessionSections, singleSessionId)
    : null
  const anyAssigned = sessionIds.some(
    (id) => getSessionSectionId(sidebarSessionSections, id) !== null
  )

  const handleAssign = (sectionId: string): void => {
    if (singleSessionId) {
      assignSessionToSidebarSection(singleSessionId, sectionId)
      return
    }
    assignSessionsToSidebarSection(sessionIds, sectionId)
  }

  const handleRemove = (): void => {
    if (singleSessionId) {
      removeSessionFromSidebarSection(singleSessionId)
      return
    }
    removeSessionsFromSidebarSections(sessionIds)
  }

  const handleOpenCreate = (): void => {
    openSidebarSessionSectionDialog({
      mode: 'create',
      pendingSessionIds: [...sessionIds]
    })
  }

  return { sections, currentSectionId, anyAssigned, handleAssign, handleRemove, handleOpenCreate }
}

export function SessionSectionMoveMenuItems({
  sessionIds,
  leadingSeparator = false
}: SessionSectionMoveMenuItemsProps): React.JSX.Element | null {
  const t = useTranslate()
  const { sections, currentSectionId, anyAssigned, handleAssign, handleRemove, handleOpenCreate } =
    useSessionSectionMoveModel(sessionIds)

  if (sessionIds.length === 0) {
    return null
  }

  return (
    <>
      {leadingSeparator ? <ContextMenuSeparator /> : null}
      <ContextMenuSub>
        <ContextMenuSubTrigger>
          <FolderInput className="size-3.5 shrink-0" />
          {t('sidebar.sessionSections.moveToSection', 'Move to section')}
        </ContextMenuSubTrigger>
        <ContextMenuSubContent className="w-48">
          {sections.map((section) => {
            const isCurrent = currentSectionId === section.id
            return (
              <ContextMenuItem key={section.id} onSelect={() => handleAssign(section.id)}>
                <span className="flex w-full min-w-0 items-center justify-between gap-2">
                  <span className="min-w-0 truncate">{section.name}</span>
                  {isCurrent ? <Check className="size-3.5 shrink-0 text-foreground" /> : null}
                </span>
              </ContextMenuItem>
            )
          })}
          {sections.length > 0 ? <ContextMenuSeparator /> : null}
          <ContextMenuItem onSelect={handleOpenCreate}>
            <Plus className="size-3.5 shrink-0" />
            {t('sidebar.sessionSections.newSectionEllipsis', 'New section…')}
          </ContextMenuItem>
        </ContextMenuSubContent>
      </ContextMenuSub>
      {anyAssigned ? (
        <ContextMenuItem onSelect={handleRemove}>
          <FolderMinus className="size-3.5 shrink-0" />
          {t('sidebar.sessionSections.removeFromSection', 'Remove from section')}
        </ContextMenuItem>
      ) : null}
    </>
  )
}

export function SessionSectionMoveDropdownItems({
  sessionIds,
  leadingSeparator = false
}: SessionSectionMoveMenuItemsProps): React.JSX.Element | null {
  const t = useTranslate()
  const { sections, currentSectionId, anyAssigned, handleAssign, handleRemove, handleOpenCreate } =
    useSessionSectionMoveModel(sessionIds)

  if (sessionIds.length === 0) {
    return null
  }

  return (
    <>
      {leadingSeparator ? <DropdownMenuSeparator /> : null}
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <FolderInput className="size-3.5 shrink-0" />
          {t('sidebar.sessionSections.moveToSection', 'Move to section')}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="w-48">
          {sections.map((section) => {
            const isCurrent = currentSectionId === section.id
            return (
              <DropdownMenuItem key={section.id} onSelect={() => handleAssign(section.id)}>
                <span className="flex w-full min-w-0 items-center justify-between gap-2">
                  <span className="min-w-0 truncate">{section.name}</span>
                  {isCurrent ? <Check className="size-3.5 shrink-0 text-foreground" /> : null}
                </span>
              </DropdownMenuItem>
            )
          })}
          {sections.length > 0 ? <DropdownMenuSeparator /> : null}
          <DropdownMenuItem onSelect={handleOpenCreate}>
            <Plus className="size-3.5 shrink-0" />
            {t('sidebar.sessionSections.newSectionEllipsis', 'New section…')}
          </DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      {anyAssigned ? (
        <DropdownMenuItem onSelect={handleRemove}>
          <FolderMinus className="size-3.5 shrink-0" />
          {t('sidebar.sessionSections.removeFromSection', 'Remove from section')}
        </DropdownMenuItem>
      ) : null}
    </>
  )
}
