import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { SidebarSessionSectionsSchema } from '../../sidebar-sections/session-section-schema'

export const ClientUiSidebarFields = {
  sidebarBotsHeight: lazyZodSchema(() => z.number().finite().nullable().optional()),
  sidebarProjectsFirst: lazyZodSchema(() => z.boolean().optional()),
  sidebarSessionSections: lazyZodSchema(() => SidebarSessionSectionsSchema.optional())
}
