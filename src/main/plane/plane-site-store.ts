import { createHash } from 'node:crypto'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { credentialFileExists, inCredentialFileOrder } from '../credentials/credential-file-io'
import { readCredentialFileProtection } from '../credentials/credential-file-protection'
import { writeEncryptedCredential } from '../credentials/integration-credential-file'
import { createIntegrationStateFileCache } from '../credentials/integration-state-file-cache'
import { createIntegrationTokenFileCache } from '../credentials/integration-token-file-cache'
import type { SecretAtRestProtection } from '../../shared/secure-storage/secret-at-rest-protection'
import {
  normalizePlaneBaseUrl,
  normalizePlaneWorkspaceSlug
} from '../../shared/plane/plane-issue-url'
import type { PlaneSite, PlaneSiteSelection, PlaneViewer } from '../../shared/plane/plane-types'
import { isPlaneRecord } from './plane-http'

export type PlaneSiteFile = {
  version: 1
  activeSiteId: string | null
  selectedSiteId: PlaneSiteSelection | null
  sites: PlaneSite[]
}

function getOrcaDir(): string {
  return join(homedir(), '.orca')
}

function getSiteFilePath(): string {
  return join(getOrcaDir(), 'plane-sites.json')
}

export function getPlaneTokenDir(): string {
  return join(getOrcaDir(), 'plane-tokens')
}

function getTokenPath(siteId: string): string {
  return join(getPlaneTokenDir(), `${Buffer.from(siteId).toString('base64url')}.enc`)
}

const siteFileCache = createIntegrationStateFileCache({
  filePath: getSiteFilePath,
  readFromDisk: readSiteFileFromDisk
})

const tokenFileCache = createIntegrationTokenFileCache({
  service: 'Plane',
  filePath: getTokenPath
})

export function getPlaneSiteId(baseUrl: string, workspaceSlug: string, viewerId: string): string {
  return createHash('sha256')
    .update(`${baseUrl}\n${workspaceSlug.toLowerCase()}\n${viewerId.toLowerCase()}`)
    .digest('base64url')
    .slice(0, 24)
}

export function defaultPlaneSiteDisplayName(baseUrl: string, workspaceSlug: string): string {
  try {
    const url = new URL(baseUrl)
    return `${url.host} / ${workspaceSlug}`
  } catch {
    return workspaceSlug
  }
}

export function siteToPlaneViewer(site: PlaneSite | null): PlaneViewer | null {
  if (!site) {
    return null
  }
  return {
    id: site.viewerId,
    displayName: site.viewerDisplayName,
    email: site.viewerEmail
  }
}

async function ensureDir(dir: string): Promise<void> {
  if (!(await credentialFileExists(dir))) {
    await mkdir(dir, { recursive: true })
  }
}

function emptySiteFile(): PlaneSiteFile {
  return {
    version: 1,
    activeSiteId: null,
    selectedSiteId: null,
    sites: []
  }
}

function normalizeStoredSite(input: unknown): PlaneSite | null {
  if (!isPlaneRecord(input)) {
    return null
  }
  const record = input
  if (
    typeof record.id !== 'string' ||
    typeof record.baseUrl !== 'string' ||
    typeof record.workspaceSlug !== 'string' ||
    typeof record.viewerId !== 'string'
  ) {
    return null
  }
  try {
    const baseUrl = normalizePlaneBaseUrl(record.baseUrl)
    const workspaceSlug = normalizePlaneWorkspaceSlug(record.workspaceSlug)
    const displayName =
      typeof record.displayName === 'string' && record.displayName.trim()
        ? record.displayName.trim()
        : defaultPlaneSiteDisplayName(baseUrl, workspaceSlug)
    const viewerDisplayName =
      typeof record.viewerDisplayName === 'string' && record.viewerDisplayName.trim()
        ? record.viewerDisplayName.trim()
        : record.viewerId
    const viewerEmail =
      typeof record.viewerEmail === 'string' && record.viewerEmail.trim()
        ? record.viewerEmail.trim()
        : null
    return {
      id: record.id,
      baseUrl,
      workspaceSlug,
      displayName,
      viewerId: record.viewerId,
      viewerDisplayName,
      viewerEmail
    }
  } catch {
    return null
  }
}

async function readSiteFileFromDisk(): Promise<PlaneSiteFile> {
  const path = getSiteFilePath()
  if (!(await credentialFileExists(path))) {
    return emptySiteFile()
  }
  try {
    const parsed: Partial<PlaneSiteFile> = JSON.parse(await readFile(path, { encoding: 'utf-8' }))
    const sites = Array.isArray(parsed.sites)
      ? parsed.sites
          .map((site) => normalizeStoredSite(site))
          .filter((site): site is PlaneSite => site !== null)
      : []
    const activeSiteId =
      typeof parsed.activeSiteId === 'string' &&
      sites.some((site) => site.id === parsed.activeSiteId)
        ? parsed.activeSiteId
        : (sites[0]?.id ?? null)
    const selectedSiteId =
      parsed.selectedSiteId === 'all' ||
      (typeof parsed.selectedSiteId === 'string' &&
        sites.some((site) => site.id === parsed.selectedSiteId))
        ? parsed.selectedSiteId
        : activeSiteId
    return { version: 1, activeSiteId, selectedSiteId, sites }
  } catch {
    return emptySiteFile()
  }
}

async function selectableSiteFile(file: PlaneSiteFile): Promise<PlaneSiteFile> {
  const presence = await Promise.all(file.sites.map((site) => hasStoredPlaneToken(site.id)))
  const sites = file.sites.filter((_, index) => presence[index])
  const activeSiteId =
    file.activeSiteId && sites.some((site) => site.id === file.activeSiteId)
      ? file.activeSiteId
      : (sites[0]?.id ?? null)
  const selectedSiteId =
    file.selectedSiteId === 'all'
      ? 'all'
      : file.selectedSiteId && sites.some((site) => site.id === file.selectedSiteId)
        ? file.selectedSiteId
        : activeSiteId
  return { version: 1, activeSiteId, selectedSiteId, sites }
}

export async function getPlaneSiteFile(): Promise<PlaneSiteFile> {
  const file = await inCredentialFileOrder(getSiteFilePath(), () => siteFileCache.get())
  return selectableSiteFile(file)
}

export async function listPlaneSites(): Promise<PlaneSite[]> {
  return (await getPlaneSiteFile()).sites
}

export async function writePlaneSiteFile(file: PlaneSiteFile): Promise<void> {
  return inCredentialFileOrder(getSiteFilePath(), async () => {
    await ensureDir(getOrcaDir())
    const next = await selectableSiteFile(file)
    await writeFile(getSiteFilePath(), JSON.stringify(next, null, 2), {
      encoding: 'utf-8',
      mode: 0o600
    })
    siteFileCache.invalidate()
  })
}

export async function hasStoredPlaneToken(siteId: string): Promise<boolean> {
  return tokenFileCache.has(siteId)
}

export async function getPlaneCredentialError(siteId: string): Promise<string | undefined> {
  return tokenFileCache.error(siteId)
}

export async function readPlaneToken(siteId: string): Promise<string | null> {
  return tokenFileCache.read(siteId)
}

export async function getPlaneSiteTokenProtection(
  siteId: string
): Promise<SecretAtRestProtection | null> {
  return readCredentialFileProtection(getTokenPath(siteId))
}

export async function savePlaneToken(siteId: string, apiKey: string): Promise<void> {
  return inCredentialFileOrder(`${getTokenPath(siteId)}.mutation`, async () => {
    await ensureDir(getOrcaDir())
    await ensureDir(getPlaneTokenDir())
    await writeEncryptedCredential('Plane', getTokenPath(siteId), apiKey)
    tokenFileCache.forget(siteId)
  })
}

export async function deletePlaneToken(siteId: string): Promise<void> {
  return inCredentialFileOrder(`${getTokenPath(siteId)}.mutation`, async () => {
    tokenFileCache.forget(siteId)
    try {
      await unlink(getTokenPath(siteId))
    } catch {}
  })
}

export function inPlaneSiteRegistryOrder<T>(run: () => Promise<T>): Promise<T> {
  return inCredentialFileOrder(`${getSiteFilePath()}.registry`, run)
}

export function resetPlaneSiteStoreCaches(): void {
  siteFileCache.invalidate()
  tokenFileCache.clear()
}
