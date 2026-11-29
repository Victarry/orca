export const SIDEBAR_SESSION_SECTIONS_GROUP_KEY = 'session-sections'

export type SessionSection = {
  id: string
  name: string
  collapsed?: boolean
  sessionIds: string[]
}

export type SidebarSessionSectionsState = {
  sections: SessionSection[]
}
