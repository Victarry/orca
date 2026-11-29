import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const SessionSectionSchema = lazyZodSchema(() =>
  z
    .object({
      id: z.string(),
      name: z.string(),
      collapsed: z.boolean().optional(),
      sessionIds: z.array(z.string())
    })
    .strict()
)

export const SidebarSessionSectionsSchema = lazyZodSchema(() =>
  z
    .object({
      sections: z.array(SessionSectionSchema)
    })
    .strict()
)
