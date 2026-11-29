import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  PLANE_PRIORITIES,
  type PlaneComment,
  type PlaneConnectionStatus,
  type PlaneCreateIssueResult,
  type PlaneIssue,
  type PlaneMutationResult,
  type PlanePriority,
  type PlaneProject,
  type PlaneSite,
  type PlaneState,
  type PlaneViewer
} from '../../shared/plane/plane-types'
import { isPlaneIssueKey, parsePlaneIssueUrl } from '../../shared/plane/plane-issue-url'
import { readCommandBody } from '../arguments/command-body-input'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  formatPlaneCommentList,
  formatPlaneConnections,
  formatPlaneCreate,
  formatPlaneIssueDetail,
  formatPlaneIssueList,
  formatPlaneProjectList,
  formatPlaneStateList
} from './plane-format'
import { resolvePlaneTarget } from './plane-target'

async function readApiKeyFlag(context: HandlerContext): Promise<string> {
  const inline = getOptionalStringFlag(context.flags, 'api-key')?.trim()
  const filePath = getOptionalStringFlag(context.flags, 'api-key-file')?.trim()
  if (Boolean(inline) === Boolean(filePath)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass exactly one of --api-key <key> or --api-key-file <path>.'
    )
  }
  if (inline) {
    return inline
  }
  try {
    const raw = await readFile(resolve(context.cwd, filePath!), 'utf-8')
    const key = raw.trim()
    if (!key) {
      throw new RuntimeClientError('invalid_argument', 'Plane API key file is empty.')
    }
    return key
  } catch (error) {
    if (error instanceof RuntimeClientError) {
      throw error
    }
    throw new RuntimeClientError('invalid_argument', `Unable to read API key file: ${filePath}`)
  }
}

async function readDescription(context: HandlerContext): Promise<string | undefined> {
  const inline = getOptionalStringFlag(context.flags, 'description')
  const filePath = getOptionalStringFlag(context.flags, 'description-file')
  if (inline !== undefined && filePath !== undefined) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass either --description or --description-file, not both.'
    )
  }
  if (inline !== undefined) {
    return inline
  }
  if (filePath !== undefined) {
    return readFile(resolve(context.cwd, filePath), 'utf-8')
  }
  return undefined
}

function parsePriority(context: HandlerContext): PlanePriority | undefined {
  const raw = getOptionalStringFlag(context.flags, 'priority')?.trim().toLowerCase()
  if (!raw) {
    return undefined
  }
  if (PLANE_PRIORITIES.includes(raw as PlanePriority)) {
    return raw as PlanePriority
  }
  throw new RuntimeClientError(
    'invalid_argument',
    `--priority must be one of: ${PLANE_PRIORITIES.join(', ')}.`
  )
}

export const PLANE_HANDLERS: Record<string, CommandHandler> = {
  'plane connection': async (context) => {
    const response = await context.client.call<PlaneConnectionStatus>('plane.status')
    printResult(response, context.json, formatPlaneConnections)
  },
  'plane connection add': async (context) => {
    const baseUrl = getRequiredStringFlag(context.flags, 'base-url').trim()
    const workspaceSlug = getRequiredStringFlag(context.flags, 'workspace').trim()
    const displayName = getOptionalStringFlag(context.flags, 'name')?.trim()
    const apiKey = await readApiKeyFlag(context)
    const response = await context.client.call<
      { ok: true; viewer: PlaneViewer; site: PlaneSite } | { ok: false; error: string }
    >('plane.connect', { baseUrl, workspaceSlug, apiKey, displayName })
    if (!response.result.ok) {
      throw new RuntimeClientError('plane_connect_failed', response.result.error)
    }
    const { site, viewer } = response.result
    printResult(
      { ...response, result: { ok: true, site, viewer } },
      context.json,
      () => `Connected Plane site ${site.displayName} (${site.id}) as ${viewer.displayName}`
    )
  },
  'plane connection remove': async (context) => {
    const siteId = getOptionalStringFlag(context.flags, 'site')?.trim()
    const response = await context.client.call<{ ok: true }>('plane.disconnect', { siteId })
    printResult(response, context.json, () =>
      siteId ? `Disconnected Plane site ${siteId}.` : 'Disconnected all Plane sites.'
    )
  },
  'plane connection test': async (context) => {
    const target = await resolvePlaneTarget(context)
    const response = await context.client.call<
      { ok: true; viewer: PlaneViewer } | { ok: false; error: string }
    >('plane.testConnection', { siteId: target.siteId })
    if (!response.result.ok) {
      throw new RuntimeClientError('plane_connection_failed', response.result.error)
    }
    const viewer = response.result.viewer
    printResult(
      response,
      context.json,
      () => `Plane connection OK: ${target.site.displayName} (${viewer.displayName})`
    )
  },
  'plane connection select': async (context) => {
    const siteId = getRequiredStringFlag(context.flags, 'site').trim()
    const response = await context.client.call<PlaneConnectionStatus>('plane.selectSite', {
      siteId
    })
    printResult(response, context.json, formatPlaneConnections)
  },
  'plane projects': async (context) => {
    const target = await resolvePlaneTarget(context)
    const response = await context.client.call<PlaneProject[]>('plane.listProjects', {
      siteId: target.siteId,
      strict: true
    })
    printResult(response, context.json, formatPlaneProjectList)
  },
  'plane list': async (context) => {
    const target = await resolvePlaneTarget(context)
    const projectIdOrKey = getOptionalStringFlag(context.flags, 'project')?.trim()
    const stateIdOrName = getOptionalStringFlag(context.flags, 'state')?.trim()
    const search = getOptionalStringFlag(context.flags, 'search')?.trim()
    const limit = getOptionalPositiveIntegerFlag(context.flags, 'limit')
    const response = await context.client.call<PlaneIssue[]>('plane.listIssues', {
      siteId: target.siteId,
      projectIdOrKey,
      stateIdOrName,
      search,
      limit,
      strict: true
    })
    printResult(response, context.json, formatPlaneIssueList)
  },
  'plane issue': async (context) => {
    const target = await resolvePlaneTarget(context, getRequiredStringFlag(context.flags, 'issue'))
    const response = await context.client.call<PlaneIssue | null>('plane.getIssue', {
      keyOrUrl: target.keyOrUrl,
      siteId: target.siteId,
      strict: true
    })
    if (!response.result) {
      throw new RuntimeClientError(
        'plane_issue_not_found',
        `Plane issue not found: ${target.keyOrUrl}`
      )
    }
    const commentsResponse = await context.client.call<PlaneComment[]>('plane.issueComments', {
      keyOrUrl: response.result.key,
      siteId: target.siteId
    })
    const comments = commentsResponse.result ?? []
    printResult(
      { ...response, result: { ...response.result, comments } },
      context.json,
      (payload) => formatPlaneIssueDetail(payload, payload.comments)
    )
  },
  'plane create': async (context) => {
    const projectIdOrKey = getRequiredStringFlag(context.flags, 'project').trim()
    const title = getRequiredStringFlag(context.flags, 'title').trim()
    const description = await readDescription(context)
    const priority = parsePriority(context)
    const stateIdOrName = getOptionalStringFlag(context.flags, 'state')?.trim()
    const labels = getRepeatedStringFlag(context.flags, 'label')
      .map((entry) => entry.trim())
      .filter(Boolean)
    const target = await resolvePlaneTarget(context)
    const response = await context.client.call<PlaneCreateIssueResult>('plane.createIssue', {
      siteId: target.siteId,
      projectIdOrKey,
      title,
      description,
      priority,
      stateIdOrName,
      ...(labels.length > 0 ? { labels } : {})
    })
    if (!response.result.ok) {
      throw new RuntimeClientError('plane_write_failed', response.result.error)
    }
    printResult({ ...response, result: response.result }, context.json, formatPlaneCreate)
  },
  'plane status list': async (context) => {
    const projectOrIssue = getRequiredStringFlag(context.flags, 'target').trim()
    const isIssueRef =
      isPlaneIssueKey(projectOrIssue) || parsePlaneIssueUrl(projectOrIssue) !== null
    const target = isIssueRef
      ? await resolvePlaneTarget(context, projectOrIssue)
      : await resolvePlaneTarget(context)
    let projectIdOrKey = projectOrIssue
    if (isIssueRef) {
      const { result: issue } = await context.client.call<PlaneIssue | null>('plane.getIssue', {
        keyOrUrl: target.keyOrUrl,
        siteId: target.siteId,
        strict: true
      })
      if (!issue) {
        throw new RuntimeClientError(
          'plane_issue_not_found',
          `Plane issue not found: ${projectOrIssue}`
        )
      }
      projectIdOrKey = issue.project.id
    }
    const response = await context.client.call<PlaneState[]>('plane.listStates', {
      projectIdOrKey,
      siteId: target.siteId,
      strict: true
    })
    printResult(response, context.json, formatPlaneStateList)
  },
  'plane status set': async (context) => {
    const target = await resolvePlaneTarget(context, getRequiredStringFlag(context.flags, 'issue'))
    const state =
      getOptionalStringFlag(context.flags, 'state')?.trim() ??
      getOptionalStringFlag(context.flags, 'to')?.trim()
    if (!state) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass the target state name or ID (e.g. `orca plane status set VIC-301 "In Progress"`).'
      )
    }
    const response = await context.client.call<PlaneMutationResult>('plane.updateIssue', {
      keyOrUrl: target.keyOrUrl,
      siteId: target.siteId,
      updates: { stateIdOrName: state }
    })
    if (!response.result.ok) {
      throw new RuntimeClientError('plane_write_failed', response.result.error)
    }
    printResult(
      { ...response, result: { ok: true, issue: target.keyOrUrl, state, siteId: target.siteId } },
      context.json,
      () => `Updated ${target.keyOrUrl} state to "${state}" (${target.site.displayName})`
    )
  },
  'plane comment list': async (context) => {
    const target = await resolvePlaneTarget(context, getRequiredStringFlag(context.flags, 'issue'))
    const response = await context.client.call<PlaneComment[]>('plane.issueComments', {
      keyOrUrl: target.keyOrUrl,
      siteId: target.siteId,
      strict: true
    })
    printResult(response, context.json, formatPlaneCommentList)
  },
  'plane comment add': async (context) => {
    const target = await resolvePlaneTarget(context, getRequiredStringFlag(context.flags, 'issue'))
    const body = await readCommandBody(context.flags, context.cwd, {
      required: true,
      maximumCharacters: 100_000,
      tooLargeCode: 'plane_body_too_large',
      label: 'Plane comment'
    })
    if (!body?.trim()) {
      throw new RuntimeClientError('invalid_argument', 'Comment body cannot be blank.')
    }
    const response = await context.client.call<
      { ok: true; id: string; key: string; url: string } | { ok: false; error: string }
    >('plane.addIssueComment', {
      keyOrUrl: target.keyOrUrl,
      body: body.trim(),
      siteId: target.siteId
    })
    if (!response.result.ok) {
      throw new RuntimeClientError('plane_write_failed', response.result.error)
    }
    const { key, url } = response.result
    printResult(response, context.json, () => `Commented on ${key}\nURL: ${url}`)
  }
}
