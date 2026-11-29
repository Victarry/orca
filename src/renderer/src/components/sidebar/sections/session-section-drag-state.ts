import { useSyncExternalStore } from 'react'

export const SESSION_DRAG_MIME = 'application/x-orca-sidebar-session'
export const SECTION_DRAG_MIME = 'application/x-orca-sidebar-section'

export type ActiveSidebarSectionDrag =
  | { kind: 'session'; sessionId: string; sourceSectionId: string | null }
  | { kind: 'section'; sectionId: string }

let activeDrag: ActiveSidebarSectionDrag | null = null
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function startSessionDrag(
  dataTransfer: DataTransfer | null,
  sessionId: string,
  sourceSectionId: string | null
): void {
  activeDrag = { kind: 'session', sessionId, sourceSectionId }
  if (dataTransfer) {
    dataTransfer.effectAllowed = 'move'
    dataTransfer.setData(SESSION_DRAG_MIME, sessionId)
    dataTransfer.setData('text/plain', sessionId)
  }
  emit()
}

export function startSectionDrag(dataTransfer: DataTransfer | null, sectionId: string): void {
  activeDrag = { kind: 'section', sectionId }
  if (dataTransfer) {
    dataTransfer.effectAllowed = 'move'
    dataTransfer.setData(SECTION_DRAG_MIME, sectionId)
    dataTransfer.setData('text/plain', sectionId)
  }
  emit()
}

export function clearSidebarSectionDrag(): void {
  if (activeDrag === null) {
    return
  }
  activeDrag = null
  emit()
}

export function readDraggedSessionId(dataTransfer: DataTransfer | null): string | null {
  if (activeDrag?.kind === 'session') {
    return activeDrag.sessionId
  }
  const fromMime = dataTransfer?.getData(SESSION_DRAG_MIME)?.trim()
  return fromMime || null
}

export function readDraggedSectionId(dataTransfer: DataTransfer | null): string | null {
  if (activeDrag?.kind === 'section') {
    return activeDrag.sectionId
  }
  const fromMime = dataTransfer?.getData(SECTION_DRAG_MIME)?.trim()
  return fromMime || null
}

export function isDraggingSession(dataTransfer: DataTransfer | null): boolean {
  if (activeDrag?.kind === 'session') {
    return true
  }
  return Boolean(dataTransfer?.types && Array.from(dataTransfer.types).includes(SESSION_DRAG_MIME))
}

export function isDraggingSection(dataTransfer: DataTransfer | null): boolean {
  if (activeDrag?.kind === 'section') {
    return true
  }
  return Boolean(dataTransfer?.types && Array.from(dataTransfer.types).includes(SECTION_DRAG_MIME))
}

function subscribeDrag(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getDragSnapshot(): ActiveSidebarSectionDrag | null {
  return activeDrag
}

export function useActiveSidebarSectionDrag(): ActiveSidebarSectionDrag | null {
  return useSyncExternalStore(subscribeDrag, getDragSnapshot, getDragSnapshot)
}
