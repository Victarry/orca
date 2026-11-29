import { stripPlaneHtml } from '../../shared/plane/plane-html'
import type { PlaneComment } from '../../shared/plane/plane-types'
import { planeFetchPaginated } from './plane-http'
import { resolvePlaneIssueTarget } from './plane-issue-read'
import { listMembersForProject, mapPlaneUser, planeProjectPath } from './plane-project-metadata'

export async function getPlaneIssueComments(
  keyOrUrl: string,
  siteId?: string,
  strict = false,
  signal?: AbortSignal
): Promise<PlaneComment[]> {
  try {
    const resolved = await resolvePlaneIssueTarget(keyOrUrl, siteId, signal)
    if (!resolved) {
      if (strict) {
        throw new Error(`Plane issue not found: ${keyOrUrl}`)
      }
      return []
    }
    const { client, project, issue } = resolved
    const [rawComments, members] = await Promise.all([
      planeFetchPaginated(
        client.site.baseUrl,
        client.apiKey,
        planeProjectPath(
          client.site.workspaceSlug,
          project.id,
          `work-items/${encodeURIComponent(issue.id)}/comments/`
        ),
        { signal, maxItems: 200 }
      ),
      listMembersForProject(client, project.id, signal)
    ])
    const membersById = new Map(members.map((member) => [member.id, member]))
    return rawComments
      .map((row): PlaneComment | null => {
        const id = typeof row.id === 'string' ? row.id : ''
        if (!id) {
          return null
        }
        const bodyHtml = typeof row.comment_html === 'string' ? row.comment_html : undefined
        const body =
          (typeof row.comment_stripped === 'string' && row.comment_stripped.trim()) ||
          stripPlaneHtml(bodyHtml) ||
          (typeof row.description === 'string' ? row.description.trim() : '')
        const actorRaw = row.actor ?? row.created_by
        const actor =
          actorRaw && typeof actorRaw === 'object'
            ? mapPlaneUser(actorRaw as Record<string, unknown>)
            : typeof actorRaw === 'string'
              ? (membersById.get(actorRaw) ?? { id: actorRaw, displayName: actorRaw })
              : undefined
        return {
          id,
          body,
          ...(bodyHtml ? { bodyHtml } : {}),
          createdAt: typeof row.created_at === 'string' ? row.created_at : '',
          ...(typeof row.updated_at === 'string' ? { updatedAt: row.updated_at } : {}),
          ...(actor ? { actor } : {})
        }
      })
      .filter((comment): comment is PlaneComment => comment !== null)
      .sort((a, b) => Date.parse(a.createdAt || '0') - Date.parse(b.createdAt || '0'))
  } catch (error) {
    if (strict) {
      throw error
    }
    return []
  }
}
