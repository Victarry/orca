// Single trusted host Antigravity owner resolver, Recode child-env pinning, and external vault views.

import { isAbsolute } from 'node:path'
import type { AntigravityAccountState } from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { resolveTuiAgentLaunchEnv } from '../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { nativeChatShellEnvironmentPolicy } from '../../shared/native-chat/settings/native-chat-shell-environment'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { overlayEnvironmentVariables } from '../../shared/shell/launch/environment-overlay'
import { resolveLoginShellEnvironment } from '../startup/shell-environment/login-shell-environment'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import {
  isRecodeHarnessHome,
  ORCA_ANTIGRAVITY_STORE_OWNER_ENV,
  readAntigravityStoreOwnerEnv,
  resolveAntigravityStoreOwnerState,
  type AntigravityStoreOwner
} from './antigravity-external-store'
import { getAntigravityWindowsHome } from './native-windows-credentials'
import {
  readPathEnv,
  RECODE_ACCOUNT_MANAGED_LABEL,
  RECODE_ACCOUNT_MANAGED_MESSAGE
} from './antigravity-store-resolution'
import { orderedAntigravityVault } from './native-account-order'
import { antigravityAccountState, removeAntigravityVaultAccount } from './native-account-state'
import type { AntigravityAccountStore, AntigravityAccountVault } from './native-account-store'
import type { AntigravityNativeCredential } from './native-credential-codec'
import type { AntigravityUsageReadDeps } from './native-account-usage-reading'

export const RECODE_ACCOUNT_UNVERIFIED_MESSAGE =
  'Cannot verify whether Antigravity credentials on this host are managed externally by Recode. Retry after settings finish loading.'

export type AntigravityHostLaunchSettings = Partial<
  Pick<
    GlobalSettings,
    'agentDefaultEnv' | 'nativeChatInheritShellEnvironment' | 'nativeChatShellEnvironmentVariables'
  >
>

type HostSettingsReader = () => AntigravityHostLaunchSettings | undefined

let hostSettingsReader: HostSettingsReader | null = null

/** Registers the host settings reader so host account services and standalone readers share the exact configured Antigravity launch PATH/HOME. */
export function setAntigravityHostSettingsReader(read: HostSettingsReader | null): void {
  hostSettingsReader = read
}

export function getAntigravityHostSettingsReader(): HostSettingsReader | null {
  return hostSettingsReader
}

function readEnvCaseInsensitive(env: NodeJS.ProcessEnv, key: string): string | undefined {
  if (env[key] !== undefined) {
    return env[key]
  }
  const upper = key.toUpperCase()
  return Object.entries(env).find(([name]) => name.toUpperCase() === upper)?.[1]
}

/**
 * Pins RECODE_HOME to the trusted host `process.env.RECODE_HOME` (deleting it when unset on the host)
 * and removes `ORCA_ANTIGRAVITY_STORE_OWNER` so launch/session/project overlays cannot redirect Recode.
 */
export function scrubAntigravityRecodeEnvironment(
  env: Record<string, string>,
  inherited: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  hostProcessEnv: NodeJS.ProcessEnv = process.env
): string[] {
  const removed = new Set<string>()
  const deleteKey = (target: string) => {
    if (platform !== 'win32') {
      delete env[target]
      removed.add(target)
      return
    }
    const upper = target.toUpperCase()
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === upper) {
        delete env[key]
        removed.add(key)
      }
    }
    for (const key of Object.keys(inherited)) {
      if (key.toUpperCase() === upper) {
        removed.add(key)
      }
    }
    removed.add(target)
  }

  // Never propagate chat/session/project store-owner hints into Recode children.
  deleteKey(ORCA_ANTIGRAVITY_STORE_OWNER_ENV)

  const hostRecodeHome =
    platform === 'win32'
      ? readEnvCaseInsensitive(hostProcessEnv, 'RECODE_HOME')?.trim()
      : hostProcessEnv.RECODE_HOME?.trim()
  if (hostRecodeHome) {
    if (platform === 'win32') {
      for (const key of Object.keys(env)) {
        if (key.toUpperCase() === 'RECODE_HOME' && key !== 'RECODE_HOME') {
          delete env[key]
          removed.add(key)
        }
      }
    }
    env.RECODE_HOME = hostRecodeHome
  } else {
    deleteKey('RECODE_HOME')
  }
  return [...removed]
}

function definedEntries(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      out[key] = value
    }
  }
  return out
}

async function resolveConfiguredHostAntigravityEnv(
  settings: AntigravityHostLaunchSettings | undefined,
  platform: NodeJS.Platform = process.platform
): Promise<Record<string, string>> {
  const processBase = definedEntries(process.env)
  const cachedShell = await resolveLoginShellEnvironment({ cachedOnly: true }).catch(
    () => process.env
  )
  const policy = nativeChatShellEnvironmentPolicy(
    settings
      ? {
          nativeChatInheritShellEnvironment: settings.nativeChatInheritShellEnvironment ?? false,
          nativeChatShellEnvironmentVariables: settings.nativeChatShellEnvironmentVariables ?? []
        }
      : null
  )
  const shellDefined = definedEntries(cachedShell)
  let base: Record<string, string>
  if (policy.inheritAll) {
    base = shellDefined
  } else {
    const shellPath = readPathEnv(shellDefined, platform)
    base = shellPath
      ? overlayEnvironmentVariables(processBase, { PATH: shellPath }, platform)
      : processBase
  }
  const agentOverlay = settings ? resolveTuiAgentLaunchEnv('antigravity', settings) : {}
  return overlayEnvironmentVariables(base, agentOverlay, platform)
}

function readExplicitHomeOverride(
  overlay: Readonly<Record<string, string>>,
  platform: NodeJS.Platform
): string | undefined {
  const value =
    platform === 'win32'
      ? (readEnvCaseInsensitive(overlay, 'USERPROFILE') ?? readEnvCaseInsensitive(overlay, 'HOME'))
      : overlay.HOME
  const trimmed = value?.trim()
  return trimmed || undefined
}

/** Returns the home bound to the host native credential backend (`appEnvironment.home` / Windows home). */
export function tryGetAntigravityHostBackendHome(
  platform: NodeJS.Platform = process.platform
): string | undefined {
  if (platform === 'win32') {
    return getAntigravityWindowsHome(process.env)
  }
  try {
    return getAppEnvironment().getPath('home')
  } catch {
    return undefined
  }
}

/**
 * Validates both the host native credential backend home and the configured Antigravity launch target.
 * Never returns `standard` when the backend targets a Recode harness under a mismatched launch HOME
 * or when `agy` cannot be resolved on a Recode harness host.
 */
export async function resolveHostAntigravityCredentialOwnership(options?: {
  settings?: AntigravityHostLaunchSettings
  launchEnv?: Readonly<Record<string, string>>
  executablePath?: string | null
  backendHome?: string
  homeDir?: string
  platform?: NodeJS.Platform
}): Promise<AntigravityStoreOwner | 'unknown'> {
  const explicit = readAntigravityStoreOwnerEnv(process.env)
  if (explicit !== null) {
    return explicit
  }
  const platform = options?.platform ?? process.platform
  const settings = options?.settings !== undefined ? options.settings : hostSettingsReader?.()
  const agentOverlay = settings ? resolveTuiAgentLaunchEnv('antigravity', settings) : {}
  const effectiveEnv =
    options?.launchEnv ?? (await resolveConfiguredHostAntigravityEnv(settings, platform))
  const searchPath = readPathEnv(effectiveEnv, platform)
  const explicitAgentHome = readExplicitHomeOverride(agentOverlay, platform)
  const backendHome =
    options?.backendHome ??
    options?.homeDir ??
    tryGetAntigravityHostBackendHome(platform) ??
    antigravityUserHome(effectiveEnv)
  const launchHome =
    explicitAgentHome ??
    options?.homeDir ??
    (options?.launchEnv ? antigravityUserHome(options.launchEnv) : undefined) ??
    backendHome
  const executablePath =
    options?.executablePath !== undefined
      ? options.executablePath && isAbsolute(options.executablePath)
        ? options.executablePath
        : null
      : undefined
  if (
    launchHome !== backendHome &&
    (await isRecodeHarnessHome(backendHome, process.env, platform))
  ) {
    return 'recode'
  }
  const [backendState, launchState] = await Promise.all([
    resolveAntigravityStoreOwnerState({
      executablePath,
      homeDir: backendHome,
      searchPath,
      platform
    }),
    launchHome === backendHome
      ? Promise.resolve<AntigravityStoreOwner | 'unknown'>('standard')
      : resolveAntigravityStoreOwnerState({
          executablePath,
          homeDir: launchHome,
          searchPath,
          platform
        })
  ])
  if (backendState === 'recode' || launchState === 'recode') {
    return 'recode'
  }
  return backendState === 'unknown' || launchState === 'unknown' ? 'unknown' : 'standard'
}

export async function isHostAntigravityCredentialExternallyManaged(
  options?: Parameters<typeof resolveHostAntigravityCredentialOwnership>[0]
): Promise<boolean> {
  return (await resolveHostAntigravityCredentialOwnership(options)) !== 'standard'
}

export async function isConfiguredHostAntigravityRecodeManaged(
  options?: Parameters<typeof resolveHostAntigravityCredentialOwnership>[0]
): Promise<boolean> {
  return (await resolveHostAntigravityCredentialOwnership(options)) === 'recode'
}

/** External-mode read-only account state that never touches native credentials or writes Orca vault. */
export async function readExternalAntigravityAccountState(
  store: Pick<AntigravityAccountStore, 'read'>,
  accountSwitchingEnabled: () => boolean,
  now: () => number
): Promise<AntigravityAccountState> {
  const vault = await store.read()
  return {
    ...antigravityAccountState(
      orderedAntigravityVault(vault, accountSwitchingEnabled()),
      null,
      false,
      now()
    ),
    externallyManagedBy: 'recode',
    externallyManagedLabel: RECODE_ACCOUNT_MANAGED_LABEL,
    externallyManagedNote: RECODE_ACCOUNT_MANAGED_MESSAGE
  }
}

/** Removes a saved Orca vault entry, isolating external Recode mode from native credential reads. */
export async function removeAntigravityAccountFromService(
  id: string,
  deps: Pick<AntigravityUsageReadDeps, 'store' | 'matches' | 'accountSwitchingEnabled'> & {
    withVaultWrite: <T>(operation: () => Promise<T>) => Promise<T>
    isExternallyManaged: () => Promise<boolean>
    reconcile: () => Promise<{
      vault: AntigravityAccountVault
      current: AntigravityNativeCredential | null
    }>
    toState: (login: {
      vault: AntigravityAccountVault
      current: AntigravityNativeCredential | null
    }) => AntigravityAccountState
    now: () => number
  }
): Promise<AntigravityAccountState> {
  if (await deps.isExternallyManaged()) {
    const initial = await deps.store.read()
    if (!initial.accounts.some((entry) => entry.id === id)) {
      throw new Error('Antigravity account was not found.')
    }
    await deps.withVaultWrite(() => removeAntigravityVaultAccount(deps.store, id))
    return readExternalAntigravityAccountState(deps.store, deps.accountSwitchingEnabled, deps.now)
  }
  const { vault: initial, current } = await deps.reconcile()
  const account = initial.accounts.find((entry) => entry.id === id)
  if (!account) {
    throw new Error('Antigravity account was not found.')
  }
  if (current && deps.matches(account, current)) {
    throw new Error('Switch agy to another account before removing the one it is signed in to.')
  }
  const vault = await deps.withVaultWrite(() => removeAntigravityVaultAccount(deps.store, id))
  return deps.toState({ vault, current })
}
