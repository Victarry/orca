import * as z from 'zod'

export const SessionSectionSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    collapsed: z.boolean().optional(),
    sessionIds: z.array(z.string())
  })
  .strict()

export const SidebarSessionSectionsSchema = z
  .object({
    sections: z.array(SessionSectionSchema)
  })
  .strict()
