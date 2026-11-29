import type { PlaneConnectionStatus, PlaneSite } from '../../shared/plane/plane-types'
import {
  getMatchingPlaneSites,
  isPlaneIssueKey,
  parsePlaneIssueUrl
} from '../../shared/plane/plane-issue-url'
import { getOptionalStringFlag } from '../arguments/flags'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'

export async function getPlaneConnectionStatus(
  context: HandlerContext
): Promise<PlaneConnectionStatus> {
  try {
    const { result } = await context.client.call<PlaneConnectionStatus>('plane.status')
    return result
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'Update Orca on the execution host to use Plane commands.'
      )
    }
    throw error
  }
}

export async function resolvePlaneTarget(
  context: HandlerContext,
  input?: string,
  options: { siteFlag?: string } = {}
): Promise<{ site: PlaneSite; siteId: string; keyOrUrl?: string }> {
  const parsed = input === undefined ? null : parsePlaneIssueUrl(input)
  if (input !== undefined && !parsed && !isPlaneIssueKey(input)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Expected a Plane issue key (e.g. VIC-301) or Plane issue URL.'
    )
  }

  const siteFlag = options.siteFlag ?? 'site'
  const explicit = getOptionalStringFlag(context.flags, siteFlag)?.trim()
  if (explicit === 'all') {
    throw new RuntimeClientError(
      'invalid_argument',
      `Choose one Plane site ID; --${siteFlag} all is unsupported.`
    )
  }

  const status = await getPlaneConnectionStatus(context)
  if (status.credentialError) {
    throw new RuntimeClientError('plane_credentials_unavailable', status.credentialError)
  }

  const sites = status.sites ?? []
  const matching = parsed ? getMatchingPlaneSites(parsed, sites) : sites
  const selected =
    explicit ?? (!parsed && status.selectedSiteId !== 'all' ? status.selectedSiteId : undefined)
  const candidates = selected ? matching.filter((site) => site.id === selected) : matching

  if (candidates.length !== 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      candidates.length === 0
        ? 'No matching connected Plane site. Check `orca plane connection` or connect Plane in Settings > Integrations.'
        : `Multiple Plane sites match. Select one with --${siteFlag} using \`orca plane connection\`.`
    )
  }

  const site = candidates[0]
  return {
    site,
    siteId: site.id,
    ...(input === undefined ? {} : { keyOrUrl: parsed ? input.trim() : input.trim().toUpperCase() })
  }
}
