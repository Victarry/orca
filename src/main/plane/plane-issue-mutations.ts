import { plainTextToPlaneHtml } from '../../shared/plane/plane-html'
import type {
  PlaneCreateIssueArgs,
  PlaneCreateIssueResult,
  PlaneIssueUpdate,
  PlaneLabel,
  PlaneMutationResult,
  PlaneState
} from '../../shared/plane/plane-types'
import { taskProviderFailure } from '../../shared/work-items/task-provider-failure'
import { getPlaneClients } from './plane-api-client'
import { planeFetchJson } from './plane-http'
import {
  loadPlaneProjectContext,
  mapPlaneIssue,
  normalizePlanePriority
} from './plane-issue-mapping'
import { resolvePlaneIssueTarget } from './plane-issue-read'
import { planeProjectPath, resolvePlaneProjectForClient } from './plane-project-metadata'

function resolveStateId(states: readonly PlaneState[], stateIdOrName: string): string {
  const needle = stateIdOrName.trim().toLowerCase()
  const exact = states.find(
    (state) => state.id.toLowerCase() === needle || state.name.toLowerCase() === needle
  )
  if (!exact) {
    const names = states.map((state) => state.name).join(', ')
    throw new Error(`Unknown Plane state "${stateIdOrName}". Available states: ${names || 'none'}.`)
  }
  return exact.id
}

function resolveLabelIds(labels: readonly PlaneLabel[], requested: readonly string[]): string[] {
  return requested.map((entry) => {
    const needle = entry.trim().toLowerCase()
    const match = labels.find(
      (label) => label.id.toLowerCase() === needle || label.name.toLowerCase() === needle
    )
    if (!match) {
      throw new Error(`Unknown Plane label "${entry}".`)
    }
    return match.id
  })
}

export async function createPlaneIssue(
  args: PlaneCreateIssueArgs
): Promise<PlaneCreateIssueResult> {
  const title = args.title.trim()
  if (!title) {
    return taskProviderFailure('plane.titleRequired', 'Title is required.')
  }
  const client = (await getPlaneClients(args.siteId))[0]
  if (!client) {
    return taskProviderFailure('plane.notConnected', 'Not connected to Plane.')
  }
  try {
    const project = await resolvePlaneProjectForClient(client, args.projectIdOrKey)
    if (!project) {
      return taskProviderFailure(
        'plane.projectRequired',
        `Plane project not found: ${args.projectIdOrKey}`
      )
    }
    const ctx = await loadPlaneProjectContext(client, project)
    const body: Record<string, unknown> = { name: title }
    if (args.description !== undefined) {
      body.description_html = plainTextToPlaneHtml(args.description)
    }
    if (args.priority) {
      body.priority = normalizePlanePriority(args.priority)
    }
    if (args.stateIdOrName) {
      body.state = resolveStateId(ctx.states, args.stateIdOrName)
    }
    if (args.labels && args.labels.length > 0) {
      body.labels = resolveLabelIds(ctx.labels, args.labels)
    }
    const created = await planeFetchJson<Record<string, unknown>>(
      client.site.baseUrl,
      client.apiKey,
      planeProjectPath(client.site.workspaceSlug, project.id, 'work-items/'),
      { method: 'POST', body }
    )
    const mapped = created ? mapPlaneIssue(created, client, ctx) : null
    if (!mapped) {
      return taskProviderFailure('plane.createFailed', 'Plane did not return the created issue.')
    }
    return { ok: true, id: mapped.id, key: mapped.key, url: mapped.url, issue: mapped }
  } catch (error) {
    return error instanceof Error
      ? { ok: false, error: error.message }
      : taskProviderFailure('plane.createFailed', 'Failed to create Plane issue.')
  }
}

export async function updatePlaneIssue(
  keyOrUrl: string,
  updates: PlaneIssueUpdate,
  siteId?: string
): Promise<PlaneMutationResult> {
  try {
    const resolved = await resolvePlaneIssueTarget(keyOrUrl, siteId)
    if (!resolved) {
      return taskProviderFailure('plane.updateFailed', `Plane issue not found: ${keyOrUrl}`)
    }
    const { client, project, issue } = resolved
    const ctx = await loadPlaneProjectContext(client, project)
    const body: Record<string, unknown> = {}
    if (updates.title !== undefined) {
      const title = updates.title.trim()
      if (!title) {
        return taskProviderFailure('plane.titleRequired', 'Title cannot be empty.')
      }
      body.name = title
    }
    if (updates.description !== undefined) {
      body.description_html = plainTextToPlaneHtml(updates.description)
    }
    if (updates.priority !== undefined) {
      body.priority = normalizePlanePriority(updates.priority)
    }
    if (updates.stateIdOrName !== undefined) {
      body.state = resolveStateId(ctx.states, updates.stateIdOrName)
    }
    if (updates.labels !== undefined) {
      body.labels = resolveLabelIds(ctx.labels, updates.labels)
    }
    if (updates.assigneeIds !== undefined) {
      body.assignees = updates.assigneeIds
    }
    if (Object.keys(body).length === 0) {
      return taskProviderFailure('plane.updatesRequired', 'No issue updates were specified.')
    }
    await planeFetchJson(
      client.site.baseUrl,
      client.apiKey,
      planeProjectPath(
        client.site.workspaceSlug,
        project.id,
        `work-items/${encodeURIComponent(issue.id)}/`
      ),
      { method: 'PATCH', body }
    )
    return { ok: true }
  } catch (error) {
    return error instanceof Error
      ? { ok: false, error: error.message }
      : taskProviderFailure('plane.updateFailed', 'Failed to update Plane issue.')
  }
}

export async function addPlaneIssueComment(
  keyOrUrl: string,
  bodyText: string,
  siteId?: string
): Promise<{ ok: true; id: string; key: string; url: string } | { ok: false; error: string }> {
  const trimmed = bodyText.trim()
  if (!trimmed) {
    return taskProviderFailure('plane.commentBodyRequired', 'Comment body is required.')
  }
  try {
    const resolved = await resolvePlaneIssueTarget(keyOrUrl, siteId)
    if (!resolved) {
      return taskProviderFailure('plane.commentFailed', `Plane issue not found: ${keyOrUrl}`)
    }
    const { client, project, issue } = resolved
    const created = await planeFetchJson<Record<string, unknown>>(
      client.site.baseUrl,
      client.apiKey,
      planeProjectPath(
        client.site.workspaceSlug,
        project.id,
        `work-items/${encodeURIComponent(issue.id)}/comments/`
      ),
      { method: 'POST', body: { comment_html: plainTextToPlaneHtml(trimmed) } }
    )
    const id = typeof created?.id === 'string' ? created.id : ''
    if (!id) {
      return taskProviderFailure('plane.commentFailed', 'Plane did not return the comment ID.')
    }
    return { ok: true, id, key: issue.key, url: issue.url }
  } catch (error) {
    return error instanceof Error
      ? { ok: false, error: error.message }
      : taskProviderFailure('plane.commentFailed', 'Failed to add Plane comment.')
  }
}
