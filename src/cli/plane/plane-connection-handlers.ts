import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { PlaneConnectionStatus, PlaneSite, PlaneViewer } from '../../shared/plane/plane-types'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { formatPlaneConnections } from './plane-format'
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

export const PLANE_CONNECTION_HANDLERS: Record<string, CommandHandler> = {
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
  }
}
