import type { WorkspaceAttachment } from '../../shared/worktree/types'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { JiraIssue } from '../../shared/jira/jira-types'
import {
  isResolvedJiraIssueMatch,
  JIRA_ISSUE_KEY_PATTERN,
  parseJiraIssueUrl
} from '../../shared/jira/jira-issue-url'
import { PLANE_ISSUE_KEY_PATTERN } from '../../shared/plane/plane-issue-url'
import { WORKTREE_LINKED_ITEMS_DELTA_RUNTIME_CAPABILITY } from '../../shared/workspace-attachments/workspace-attachment-capabilities'
import {
  getWorkspaceReferenceIdentity,
  parseWorkspaceReferenceUrl
} from '../../shared/workspace-attachments/workspace-reference-identity'

import type { HandlerContext } from '../dispatch/dispatch'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { getOptionalStringFlag, getRepeatedStringFlag } from '../arguments/flags'
import { resolveJiraTarget } from '../jira/jira-target'
import {
  parseReferenceProviderFlag,
  readPlaneSitesSafe,
  tryResolvePlaneBareKey,
  tryResolvePlaneUrlAttachment
} from '../plane/plane-reference-resolution'

type ReferenceInput = { key: string } | { rawUrl: string; item: WorkspaceAttachment }

export function parseReferenceUrls(urls: string[]): WorkspaceAttachment[] {
  try {
    const references = urls.map((url) => parseWorkspaceReferenceUrl(url))
    return [
      ...new Map(references.map((item) => [getWorkspaceReferenceIdentity(item), item])).values()
    ]
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      error instanceof Error ? error.message : 'Pass a full issue or review URL.'
    )
  }
}

export function parseReferenceInputs(values: string[]): ReferenceInput[] {
  return values.map((value) => {
    const trimmed = value.trim()
    if (JIRA_ISSUE_KEY_PATTERN.test(trimmed) || PLANE_ISSUE_KEY_PATTERN.test(trimmed)) {
      return { key: trimmed.toUpperCase() }
    }
    return { rawUrl: trimmed, item: parseReferenceUrls([trimmed])[0] }
  })
}

async function resolveBareJiraKey(
  context: HandlerContext,
  key: string
): Promise<WorkspaceAttachment> {
  const target = await resolveJiraTarget(context, key, { siteFlag: 'reference-site' })
  const { result: issue } = await context.client.call<JiraIssue | null>('jira.lookupIssueSummary', {
    key,
    siteId: target.siteId
  })
  const parsed = parseJiraIssueUrl(issue?.url ?? '')
  if (
    !issue ||
    !parsed ||
    !isResolvedJiraIssueMatch(parsed, target.site, issue) ||
    parsed.issueKey !== key ||
    !issue.title.trim()
  ) {
    throw new RuntimeClientError(
      'jira_issue_unavailable',
      `Jira did not return issue ${key} with a title on the selected site.`
    )
  }
  return { ...parseReferenceUrls([issue.url])[0], title: issue.title }
}

async function resolveBareIssueKey(
  context: HandlerContext,
  key: string,
  providerChoice: 'plane' | 'jira' | undefined,
  explicitSiteId: string | undefined
): Promise<WorkspaceAttachment> {
  if (providerChoice === 'plane') {
    const plane = await tryResolvePlaneBareKey(context, key, explicitSiteId)
    if (!plane) {
      throw new RuntimeClientError(
        'plane_issue_unavailable',
        `Plane did not return issue ${key} on the selected site.`
      )
    }
    return plane.attachment
  }
  if (providerChoice === 'jira') {
    return resolveBareJiraKey(context, key)
  }

  const planeSites = await readPlaneSitesSafe(context)
  const explicitIsPlaneSite =
    explicitSiteId !== undefined && planeSites.some((site) => site.id === explicitSiteId)
  if (explicitIsPlaneSite) {
    const plane = await tryResolvePlaneBareKey(context, key, explicitSiteId)
    if (!plane) {
      throw new RuntimeClientError(
        'plane_issue_unavailable',
        `Plane did not return issue ${key} on site ${explicitSiteId}.`
      )
    }
    return plane.attachment
  }

  const planeMatch = planeSites.length > 0 ? await tryResolvePlaneBareKey(context, key) : null
  let jiraMatch: WorkspaceAttachment | null = null
  let jiraError: unknown
  try {
    jiraMatch = await resolveBareJiraKey(context, key)
  } catch (error) {
    jiraError = error
  }

  if (planeMatch && jiraMatch) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Issue key ${key} exists in both Plane and Jira. Specify --provider plane|jira or --reference-site <id>.`
    )
  }
  if (planeMatch) {
    return planeMatch.attachment
  }
  if (jiraMatch) {
    return jiraMatch
  }
  if (jiraError) {
    throw jiraError
  }
  throw new RuntimeClientError(
    'invalid_argument',
    `Could not resolve ${key} on any connected Jira or Plane site.`
  )
}

export async function resolveReferenceInputs(
  context: HandlerContext,
  inputs: ReferenceInput[]
): Promise<WorkspaceAttachment[]> {
  const explicitSiteId = getOptionalStringFlag(context.flags, 'reference-site')?.trim()
  const providerChoice = parseReferenceProviderFlag(
    getOptionalStringFlag(context.flags, 'provider') ??
      getOptionalStringFlag(context.flags, 'reference-provider')
  )
  const resolvedKeys = new Map<string, WorkspaceAttachment>()
  const references = new Map<string, WorkspaceAttachment>()
  for (const input of inputs) {
    let item: WorkspaceAttachment
    if ('item' in input) {
      const planeEnriched = await tryResolvePlaneUrlAttachment(
        context,
        input.rawUrl,
        providerChoice,
        explicitSiteId
      )
      item = planeEnriched ?? input.item
    } else {
      const cached = resolvedKeys.get(input.key)
      if (cached) {
        item = cached
      } else {
        item = await resolveBareIssueKey(context, input.key, providerChoice, explicitSiteId)
        resolvedKeys.set(input.key, item)
      }
    }
    const identity = getWorkspaceReferenceIdentity(item)
    references.set(identity, { ...references.get(identity), ...item })
  }
  return [...references.values()]
}

export async function assertReferenceWritesSupported(client: RuntimeClient): Promise<void> {
  const status = await client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(WORKTREE_LINKED_ITEMS_DELTA_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot merge reference changes safely. Update Orca on the execution host.'
    )
  }
}

export function getCreateReferenceInputs(
  flags: Map<string, string | boolean>
): ReferenceInput[] | undefined {
  if (!flags.has('reference')) {
    if (flags.has('reference-site') || flags.has('reference-provider')) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--reference-site and --reference-provider require --reference.'
      )
    }
    return undefined
  }
  const legacy = ['issue', 'pr', 'linear-issue', 'gitlab-issue', 'gitlab-mr'].find((name) =>
    flags.has(name)
  )
  if (legacy) {
    throw new RuntimeClientError('invalid_argument', `Cannot combine --reference with --${legacy}.`)
  }
  const urls = getRepeatedStringFlag(flags, 'reference')
  if (urls.length === 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--reference requires a full issue or review URL, or a Jira/Plane issue key.'
    )
  }
  getOptionalStringFlag(flags, 'reference-site')
  parseReferenceProviderFlag(getOptionalStringFlag(flags, 'reference-provider'))
  return parseReferenceInputs(urls)
}
