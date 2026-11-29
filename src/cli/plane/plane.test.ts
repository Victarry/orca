import { describe, expect, it } from 'vitest'
import { findWorkspaceReferences } from '../../main/runtime/workspaces/references/runtime-reference-find'
import { getWorktreeHostIdentity } from '../../shared/worktree/host-qualified-identity'
import { JIRA_AGENT_ACCESS_RUNTIME_CAPABILITY } from '../../shared/jira/jira-agent-capability'
import type { PlaneIssue, PlaneSite } from '../../shared/plane/plane-types'
import { COMMAND_SPECS } from '../specs'
import { parseReferenceInputs, resolveReferenceInputs } from '../references/reference-input'
import type { HandlerContext } from '../dispatch/dispatch'
import type { RuntimeClient } from '../runtime/client'
import { PLANE_HANDLER_GROUP } from './plane-handler-group'
import { PLANE_HANDLERS } from './plane'

const PLANE_SITE: PlaneSite = {
  id: 'plane-site-1',
  baseUrl: 'http://plane.internal:18880',
  workspaceSlug: 'demo-workspace',
  displayName: 'Local Plane',
  viewerId: 'user-1',
  viewerDisplayName: 'Alice',
  viewerEmail: 'alice@example.internal'
}

const PLANE_ISSUE: PlaneIssue = {
  id: 'a7726434-5c1b-4968-8c66-291cb49c66d5',
  sequenceId: 301,
  key: 'VIC-301',
  siteId: PLANE_SITE.id,
  siteName: PLANE_SITE.displayName,
  workspaceSlug: PLANE_SITE.workspaceSlug,
  title: 'Native Plane integration',
  url: 'http://plane.internal:18880/demo-workspace/browse/VIC-301/',
  projectUrl:
    'http://plane.internal:18880/demo-workspace/projects/5be1aab1-53aa-579c-b3d7-8b5582e59e8e/issues/a7726434-5c1b-4968-8c66-291cb49c66d5',
  project: {
    id: '5be1aab1-53aa-579c-b3d7-8b5582e59e8e',
    identifier: 'VIC',
    name: 'Victarry',
    siteId: PLANE_SITE.id
  },
  state: { id: 'st-1', name: 'In Progress', group: 'started' },
  priority: 'high',
  labels: [],
  assignees: [],
  createdAt: '2026-11-27T10:00:00Z',
  updatedAt: '2026-11-27T16:38:33Z'
}

function makeContext(
  handlers: Record<string, (params: unknown) => unknown>,
  flags: Record<string, string | boolean> = {}
): HandlerContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub RuntimeClient implements only the call/isRemote members exercised by tests.
  const client = {
    isRemote: false,
    call: async (method: string, params?: unknown) => ({
      ok: true,
      id: 'req-1',
      result: handlers[method]?.(params)
    })
  } as unknown as RuntimeClient
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test HandlerContext provides every field consumed by resolveReferenceInputs.
  return {
    client,
    flags: new Map(Object.entries(flags)),
    json: true,
    cwd: '/tmp'
  } as unknown as HandlerContext
}

describe('plane CLI & reference binding', () => {
  it('registers every Plane command spec and handler key 1:1', () => {
    const specKeys = COMMAND_SPECS.filter((spec) => spec.path[0] === 'plane')
      .map((spec) => spec.path.join(' '))
      .sort()
    expect([...PLANE_HANDLER_GROUP.keys].sort()).toEqual(specKeys)
    expect(Object.keys(PLANE_HANDLERS).sort()).toEqual(specKeys)
  })

  it('resolves Plane bare key and standard project issue URL via reference-input', async () => {
    const context = makeContext({
      'plane.status': () => ({
        connected: true,
        viewer: null,
        sites: [PLANE_SITE],
        activeSiteId: PLANE_SITE.id,
        selectedSiteId: PLANE_SITE.id
      }),
      'plane.getIssue': () => PLANE_ISSUE,
      'status.get': () => ({ capabilities: [JIRA_AGENT_ACCESS_RUNTIME_CAPABILITY] }),
      'jira.status': () => ({ connected: false, viewer: null, sites: [] })
    })

    const fromKey = await resolveReferenceInputs(context, parseReferenceInputs(['VIC-301']))
    expect(fromKey).toHaveLength(1)
    expect(fromKey[0]).toMatchObject({
      provider: 'plane',
      type: 'issue',
      identifier: 'VIC-301',
      planeIdentifier: 'VIC-301',
      title: 'Native Plane integration',
      url: PLANE_ISSUE.url
    })

    const fromUuidUrl = await resolveReferenceInputs(
      context,
      parseReferenceInputs([PLANE_ISSUE.projectUrl!])
    )
    expect(fromUuidUrl).toHaveLength(1)
    expect(fromUuidUrl[0]).toMatchObject({
      provider: 'plane',
      identifier: 'VIC-301',
      url: PLANE_ISSUE.url
    })
  })

  it('flags ambiguity when both Plane and Jira match the same bare key unless disambiguated', async () => {
    const sharedHandlers = {
      'plane.status': () => ({
        connected: true,
        viewer: null,
        sites: [PLANE_SITE],
        activeSiteId: PLANE_SITE.id,
        selectedSiteId: PLANE_SITE.id
      }),
      'plane.getIssue': () => PLANE_ISSUE,
      'status.get': () => ({ capabilities: [JIRA_AGENT_ACCESS_RUNTIME_CAPABILITY] }),
      'jira.status': () => ({
        connected: true,
        viewer: null,
        sites: [
          {
            id: 'jira-site-1',
            siteUrl: 'https://acme.atlassian.net',
            email: 'a@acme.com',
            displayName: 'Acme',
            accountId: 'acc-1'
          }
        ],
        selectedSiteId: 'jira-site-1'
      }),
      'jira.lookupIssueSummary': () => ({
        id: '100',
        key: 'VIC-301',
        siteId: 'jira-site-1',
        title: 'Jira VIC-301',
        url: 'https://acme.atlassian.net/browse/VIC-301'
      })
    }

    await expect(
      resolveReferenceInputs(makeContext(sharedHandlers), parseReferenceInputs(['VIC-301']))
    ).rejects.toThrow(/both Plane and Jira/i)

    const chosenPlane = await resolveReferenceInputs(
      makeContext(sharedHandlers, { provider: 'plane' }),
      parseReferenceInputs(['VIC-301'])
    )
    expect(chosenPlane[0].provider).toBe('plane')
  })

  it('finds workspaces and linked agents by Plane key and browse URL', async () => {
    const result = await findWorkspaceReferences(
      { query: 'VIC-301' },
      {
        workspaces: [
          {
            id: 'repo-1::/tmp/wt-vic-301',
            hostId: 'local',
            name: 'vic-301-plane',
            repo: 'orca',
            kind: 'worktree',
            isArchived: false,
            linkedItems: [
              {
                provider: 'plane',
                type: 'issue',
                number: 0,
                identifier: 'VIC-301',
                planeIdentifier: 'VIC-301',
                title: 'Native Plane integration',
                url: PLANE_ISSUE.url
              }
            ]
          }
        ],
        agents: () =>
          new Map([
            [
              getWorktreeHostIdentity({ id: 'repo-1::/tmp/wt-vic-301', hostId: 'local' }),
              [
                {
                  hostId: 'local',
                  agent: 'claude',
                  liveness: 'live',
                  terminal: 'term-1',
                  sessionIds: ['sess-1']
                }
              ]
            ]
          ])
      }
    )

    expect(result.matches).toHaveLength(1)
    expect(result.matches[0].workspace.name).toBe('vic-301-plane')
    expect(result.matches[0].agents).toHaveLength(1)
  })
})
