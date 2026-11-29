import React, { useCallback, useId, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SIDEBAR_SESSION_SECTIONS_GROUP_KEY } from '../../../../../shared/sidebar-sections/session-section-types'
import { sanitizeSessionSectionName } from '../../../../../shared/sidebar-sections/session-section-normalization'
import type { SidebarSessionSectionDialogRequest } from '@/store/slices/sidebar-sections/sidebar-sections-slice-contract'

function NameSectionDialog({
  request,
  initialName,
  onClose
}: {
  request: Extract<SidebarSessionSectionDialogRequest, { mode: 'create' | 'rename' }>
  initialName: string
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement | null>(null)
  const inputId = useId()
  const [name, setName] = useState(initialName)
  const createSection = useAppStore((s) => s.createSidebarSessionSection)
  const renameSection = useAppStore((s) => s.renameSidebarSessionSection)
  const trimmed = sanitizeSessionSectionName(name)

  const handleSubmit = useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      if (!trimmed) {
        return
      }
      if (request.mode === 'create') {
        createSection(trimmed, request.pendingSessionIds)
        const state = useAppStore.getState()
        if (state.collapsedGroups.has(SIDEBAR_SESSION_SECTIONS_GROUP_KEY)) {
          state.toggleCollapsedGroup(SIDEBAR_SESSION_SECTIONS_GROUP_KEY)
        }
      } else {
        renameSection(request.sectionId, trimmed)
      }
      onClose()
    },
    [createSection, onClose, renameSection, request, trimmed]
  )

  const isCreate = request.mode === 'create'
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="compact"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          inputRef.current?.focus()
          inputRef.current?.select()
        }}
      >
        <DialogHeader>
          <DialogTitle size="compact">
            {isCreate
              ? t('sidebar.sessionSections.createTitle', 'New section')
              : t('sidebar.sessionSections.renameTitle', 'Rename section')}
          </DialogTitle>
          <DialogDescription size="compact">
            {isCreate
              ? t(
                  'sidebar.sessionSections.createDescription',
                  'Group sessions by topic or task across workspaces and hosts.'
                )
              : t(
                  'sidebar.sessionSections.renameDescription',
                  'Enter a new name for this section.'
                )}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={handleSubmit}>
          <div className="space-y-1">
            <Label htmlFor={inputId} variant="settings">
              {t('sidebar.sessionSections.nameLabel', 'Section name')}
            </Label>
            <Input
              id={inputId}
              ref={inputRef}
              density="compact"
              value={name}
              placeholder={t('sidebar.sessionSections.namePlaceholder', 'Section name…')}
              onChange={(event) => setName(event.target.value)}
              className="h-8"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              {t('sidebar.sessionSections.cancel', 'Cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={!trimmed}>
              {isCreate
                ? t('sidebar.sessionSections.createConfirm', 'Create')
                : t('sidebar.sessionSections.saveConfirm', 'Save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function DeleteSectionDialog({
  sectionId,
  sectionName,
  onClose
}: {
  sectionId: string
  sectionName: string
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const deleteSection = useAppStore((s) => s.deleteSidebarSessionSection)
  const confirmButtonRef = useRef<HTMLButtonElement | null>(null)

  const handleConfirm = useCallback(() => {
    deleteSection(sectionId)
    onClose()
  }, [deleteSection, onClose, sectionId])

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="compact"
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          confirmButtonRef.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle size="compact">
            {t('sidebar.sessionSections.deleteTitle', 'Delete section')}
          </DialogTitle>
          <DialogDescription size="compact">
            {t(
              'sidebar.sessionSections.deleteDescription',
              'Delete "{{name}}"? Sessions in this section will remain open and return to their workspaces.',
              { name: sectionName }
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            {t('sidebar.sessionSections.cancel', 'Cancel')}
          </Button>
          <Button
            ref={confirmButtonRef}
            type="button"
            variant="destructive"
            size="sm"
            onClick={handleConfirm}
          >
            {t('sidebar.sessionSections.deleteConfirm', 'Delete')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function SidebarSessionSectionDialogs(): React.JSX.Element | null {
  const request = useAppStore((s) => s.sidebarSessionSectionDialog)
  const sections = useAppStore((s) => s.sidebarSessionSections.sections)
  const closeDialog = useAppStore((s) => s.closeSidebarSessionSectionDialog)

  if (!request) {
    return null
  }
  if (request.mode === 'create') {
    return <NameSectionDialog key="create" request={request} initialName="" onClose={closeDialog} />
  }
  const target = sections.find((section) => section.id === request.sectionId)
  if (!target) {
    return null
  }
  if (request.mode === 'rename') {
    return (
      <NameSectionDialog
        key={`rename:${target.id}`}
        request={request}
        initialName={target.name}
        onClose={closeDialog}
      />
    )
  }
  return (
    <DeleteSectionDialog
      key={`delete:${target.id}`}
      sectionId={target.id}
      sectionName={target.name}
      onClose={closeDialog}
    />
  )
}
