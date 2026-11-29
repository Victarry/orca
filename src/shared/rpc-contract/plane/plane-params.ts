import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  OptionalFiniteNumber,
  OptionalPlainString,
  OptionalString,
  requiredString
} from '../rpc-param-primitives'
import { PLANE_PRIORITIES } from '../../plane/plane-types'

export const PlaneSiteSelection = lazyZodSchema(() =>
  z
    .object({
      siteId: OptionalString,
      strict: z.boolean().optional()
    })
    .optional()
)

export const PlaneConnect = lazyZodSchema(() =>
  z.object({
    baseUrl: requiredString('Base URL is required'),
    workspaceSlug: requiredString('Workspace slug is required'),
    apiKey: requiredString('API key is required'),
    displayName: OptionalPlainString
  })
)

export const PlaneSelectSite = lazyZodSchema(() =>
  z.object({
    siteId: requiredString('Site ID is required')
  })
)

export const PlaneProjectMetadata = lazyZodSchema(() =>
  z.object({
    projectIdOrKey: requiredString('Project is required'),
    siteId: OptionalString,
    strict: z.boolean().optional()
  })
)

export const PlaneListIssues = lazyZodSchema(() =>
  z
    .object({
      siteId: OptionalString,
      projectIdOrKey: OptionalString,
      stateIdOrName: OptionalString,
      search: OptionalPlainString,
      limit: OptionalFiniteNumber,
      strict: z.boolean().optional()
    })
    .optional()
)

export const PlaneIssueRef = lazyZodSchema(() =>
  z.object({
    keyOrUrl: requiredString('Issue key or URL is required'),
    siteId: OptionalString,
    strict: z.boolean().optional()
  })
)

export const PlaneCreateIssue = lazyZodSchema(() =>
  z.object({
    siteId: OptionalString,
    projectIdOrKey: requiredString('Project is required'),
    title: requiredString('Title is required'),
    description: OptionalPlainString,
    priority: z.enum(PLANE_PRIORITIES).optional(),
    stateIdOrName: OptionalString,
    labels: z.array(requiredString('Label cannot be empty')).optional()
  })
)

export const PlaneIssueUpdate = lazyZodSchema(() =>
  z.object({
    keyOrUrl: requiredString('Issue key or URL is required'),
    siteId: OptionalString,
    updates: z.object({
      title: OptionalString,
      description: OptionalPlainString,
      priority: z.enum(PLANE_PRIORITIES).optional(),
      stateIdOrName: OptionalString,
      labels: z.array(requiredString('Label cannot be empty')).optional(),
      assigneeIds: z.array(requiredString('Assignee ID cannot be empty')).optional()
    })
  })
)

export const PlaneIssueComment = lazyZodSchema(() =>
  z.object({
    keyOrUrl: requiredString('Issue key or URL is required'),
    body: requiredString('Comment body is required'),
    siteId: OptionalString
  })
)
