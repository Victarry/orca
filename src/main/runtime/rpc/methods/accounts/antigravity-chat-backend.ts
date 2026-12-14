import { isAbsolute } from 'node:path'
import type {
  AntigravityAccountState,
  AntigravityAccountTarget
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  forgetAntigravityHostAcpChecks,
  isAntigravityHostAccountHome,
  readyAntigravityHostAcpVersion
} from '../../../../antigravity/antigravity-host-acp'
import { isAntigravityAgyOrcaAccountHome } from '../../../../antigravity/antigravity-agy-orca-home'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  resolveHostStructuredAgentLaunchEnvironment,
  type LaunchEnvironmentSettings
} from '../../../agent-session/launch/structured-agent-launch-support'
import { acpHostBackendInput } from '../../../../acp/launch/acp-launch-command'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../../antigravity/antigravity-acp-launch-spec'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  antigravityAgySignIn,
  savedChatAuthIsPersonal,
  savedChatAuthUsesAgyLogin
} from '../../../../antigravity/antigravity-chat-route'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'
import { antigravityUsesFileStoreAsync } from '../../../../antigravity/native-file-credentials'
import { envSelectsAgyAdcAuth } from '../../../../antigravity/antigravity-chat-credential'
import { AGY_HOST_SELECTION } from '../../../../antigravity/agy-account-selection'
import { readAntigravityStoreOwnerEnv } from '../../../../antigravity/antigravity-external-store'
import {
  RECODE_ACCOUNT_UNVERIFIED_MESSAGE,
  resolveHostAntigravityCredentialOwnership,
  tryGetAntigravityHostBackendHome
} from '../../../../antigravity/antigravity-host-store-owner'
import {
  RECODE_ACCOUNT_MANAGED_LABEL,
  RECODE_ACCOUNT_MANAGED_MESSAGE
} from '../../../../antigravity/antigravity-store-resolution'
import { retireAgySharedServers } from '../../../../antigravity/agy-direct-login-revision'
import {
  resolveWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT
} from '../../../../wsl/discovery/wsl-default-distro'

const CHAT_BACKEND_WAIT_MS = 1_500
const LAUNCH_HOME_WAIT_MS = 1_000

type MaybeStoreRuntime = Partial<Pick<OrcaRuntimeService, 'requireStore'>>
export type HostAntigravityOwnership = 'recode' | 'standard' | 'unknown'

function hasRequireStore(
  runtime: MaybeStoreRuntime
): runtime is Pick<OrcaRuntimeService, 'requireStore'> {
  return typeof runtime.requireStore === 'function'
}

/** The agy new chats on this host would run, found where launches look; bare when absent. */
async function hostAgyInput(runtime: Pick<OrcaRuntimeService, 'requireStore'>) {
  const settings = runtime.requireStore().getSettings()
  const env = await resolveHostStructuredAgentLaunchEnvironment('antigravity', settings)
  // Someone is looking (a chat or Settings), so agy may be started once to answer.
  return acpHostBackendInput(ANTIGRAVITY_LAUNCH_SPEC, env, getProfileUserDataPath(), settings, {
    startsProgram: true
  })
}

/** Resolves host Antigravity ownership while preserving `runtime`'s `this` binding and distinguishing unverified lookups from `standard`. */
export async function resolveHostAntigravityOwnership(
  runtime: MaybeStoreRuntime,
  input?: Awaited<ReturnType<typeof hostAgyInput>>
): Promise<HostAntigravityOwnership> {
  const explicit = readAntigravityStoreOwnerEnv()
  if (explicit !== null) {
    return explicit
  }
  const resolved =
    input !== undefined
      ? input
      : hasRequireStore(runtime)
        ? await withTimeout(
            hostAgyInput(runtime).catch(() => null),
            CHAT_BACKEND_WAIT_MS,
            null
          )
        : null
  if (!resolved) {
    return 'unknown'
  }
  return resolveHostAntigravityCredentialOwnership({
    launchEnv: resolved.env,
    executablePath: isAbsolute(resolved.command) ? resolved.command : null,
    backendHome: tryGetAntigravityHostBackendHome(),
    homeDir: resolved.homePath
  })
}

/** Whether the host's Antigravity login/storage is confirmed to be externally managed by Recode. */
export async function isHostAntigravityRecodeManaged(
  runtime: MaybeStoreRuntime,
  input?: Awaited<ReturnType<typeof hostAgyInput>>
): Promise<boolean> {
  return (await resolveHostAntigravityOwnership(runtime, input)) === 'recode'
}

/** Rejects host credential mutations when the service or configured launch target is Recode-managed or unverified. */
export async function assertHostAntigravitySelectAllowed(
  runtime: MaybeStoreRuntime,
  service: { isManagedExternally: () => Promise<boolean> }
): Promise<void> {
  if ((await service.isManagedExternally()) || readAntigravityStoreOwnerEnv() === 'recode') {
    throw new Error(RECODE_ACCOUNT_MANAGED_MESSAGE)
  }
  if (!hasRequireStore(runtime)) {
    return
  }
  let settings: ReturnType<ReturnType<OrcaRuntimeService['requireStore']>['getSettings']>
  try {
    settings = runtime.requireStore().getSettings()
  } catch {
    throw new Error(RECODE_ACCOUNT_UNVERIFIED_MESSAGE)
  }
  if (settings.agentDefaultEnv?.antigravity) {
    const ownership = await resolveHostAntigravityCredentialOwnership({
      settings,
      backendHome: tryGetAntigravityHostBackendHome()
    })
    if (ownership === 'recode') {
      throw new Error(RECODE_ACCOUNT_MANAGED_MESSAGE)
    }
    if (ownership === 'unknown') {
      throw new Error(RECODE_ACCOUNT_UNVERIFIED_MESSAGE)
    }
  }
}

export async function assertHostAntigravitySignInAllowed(
  runtime: MaybeStoreRuntime,
  input?: Awaited<ReturnType<typeof hostAgyInput>>,
  service?: { isManagedExternally: () => Promise<boolean> }
): Promise<void> {
  if (service && (await service.isManagedExternally())) {
    throw new Error(RECODE_ACCOUNT_MANAGED_MESSAGE)
  }
  const ownership = await resolveHostAntigravityOwnership(runtime, input)
  if (ownership === 'recode') {
    throw new Error(RECODE_ACCOUNT_MANAGED_MESSAGE)
  }
  if (ownership === 'unknown') {
    throw new Error(RECODE_ACCOUNT_UNVERIFIED_MESSAGE)
  }
}

/** Where new chats on this host run, and agy's own sign-in for those on its home. */
async function hostChatRoute(
  runtime: OrcaRuntimeService,
  input?: Awaited<ReturnType<typeof hostAgyInput>>,
  recodeManaged?: boolean
) {
  const settings = runtime.requireStore().getSettings()
  const agy = input === undefined ? await hostAgyInput(runtime) : input
  const isRecode = recodeManaged ?? (await isHostAntigravityRecodeManaged(runtime, agy))
  if (isRecode) {
    return {
      agy: agy ? await antigravityAgySignIn(agy) : ('unknown' as const),
      orcaHome: false
    }
  }
  const orcaHome = !savedChatAuthIsPersonal(settings.antigravityChatAuth)
  // Enterprise runs on Orca's home but with agy's login, so its sign-in is read too.
  if (orcaHome && !savedChatAuthUsesAgyLogin(settings.antigravityChatAuth)) {
    return { agy: false as const, orcaHome }
  }
  return { agy: agy ? await antigravityAgySignIn(agy) : ('unknown' as const), orcaHome }
}

/** Asks agy's sign-in for Google-account chats without waiting, so every surface that subscribes
 *  to it (a chat, Settings) gets an answer, not only the one that asked first. */
export function readAgySignInInBackground(runtime: OrcaRuntimeService): void {
  void hostChatRoute(runtime).catch((error: unknown) =>
    console.warn("[antigravity] agy's sign-in couldn't be read:", error)
  )
}

/** The HOME new host agy chats launch with, when it shares the login an account switch changes;
 *  a login shell or the agent's settings can set one other than Orca's own. Unknown after
 *  LAUNCH_HOME_WAIT_MS, or when unreadable. */
export type AgyLaunchSettingsRuntime = {
  requireStore: () => { getSettings: () => LaunchEnvironmentSettings }
}

export function sharedAgyLaunchHome(
  runtime: AgyLaunchSettingsRuntime
): Promise<string | undefined> {
  const read = async (): Promise<string | undefined> => {
    // agy's login is in the system keyring, which every HOME shares, unless it keeps a file per HOME.
    if (process.platform === 'win32' || (await antigravityUsesFileStoreAsync(process.env))) {
      return undefined
    }
    const settings = runtime.requireStore().getSettings()
    const env = await resolveHostStructuredAgentLaunchEnvironment('antigravity', settings)
    // The launch environment can keep a file per HOME even where Orca's own uses the keyring.
    return (await antigravityUsesFileStoreAsync(env)) ? undefined : (env.HOME ?? env.USERPROFILE)
  }
  return withTimeout(
    read().catch(() => undefined),
    LAUNCH_HOME_WAIT_MS,
    undefined
  )
}

/** agy in the terminal and on agy's own home starts with the shell's AGY_ADC_AUTH. */
async function agyLaunchUsesAdc(runtime: OrcaRuntimeService): Promise<boolean> {
  const settings = runtime.requireStore().getSettings()
  return envSelectsAgyAdcAuth(
    await resolveHostStructuredAgentLaunchEnvironment('antigravity', settings)
  )
}

/** Adds whether new chats on this host run on agy, and so on the account these rows switch. */
export async function withAntigravityChatBackend(
  runtime: OrcaRuntimeService,
  target: AntigravityAccountTarget,
  state: AntigravityAccountState
): Promise<AntigravityAccountState> {
  // Chats never run in WSL; attach the concrete distro so "WSL default" callers invalidate only it.
  if (target.runtime !== 'host') {
    const trimmed = target.wslDistro?.trim()
    const resolved =
      trimmed || (await resolveWslDefaultDistro().catch(() => UNRESOLVED_WSL_DEFAULT))
    return typeof resolved === 'string' && resolved
      ? { ...state, resolvedWslDistro: resolved }
      : state
  }
  // Found as a launch finds it (PATH, then Google's install folders), on the host, not in WSL.
  const input = await withTimeout(
    hostAgyInput(runtime).catch(() => null),
    CHAT_BACKEND_WAIT_MS,
    null
  )
  const installed = input ? { agyInstalled: isAbsolute(input.command) } : {}
  const ownership = await resolveHostAntigravityOwnership(runtime, input).catch(
    (): HostAntigravityOwnership => 'unknown'
  )
  const recodeManaged = ownership === 'recode' || state.externallyManagedBy === 'recode'
  // A cold agy check takes seconds; the rows don't wait for it, and a later refresh shows it.
  const [route, adc] = await Promise.all([
    withTimeout(
      hostChatRoute(runtime, input ?? undefined, recodeManaged).catch(() => ({
        agy: 'unknown' as const,
        orcaHome: false
      })),
      CHAT_BACKEND_WAIT_MS,
      null
    ),
    withTimeout(
      agyLaunchUsesAdc(runtime).catch(() => false),
      CHAT_BACKEND_WAIT_MS,
      false
    )
  ])
  const baseState: AntigravityAccountState = recodeManaged
    ? {
        ...state,
        currentAccount: null,
        activeAccountId: null,
        restoresSelectionAtLaunch: undefined,
        externallyManagedBy: 'recode',
        externallyManagedLabel: RECODE_ACCOUNT_MANAGED_LABEL,
        externallyManagedNote: RECODE_ACCOUNT_MANAGED_MESSAGE
      }
    : state
  const withAdc: AntigravityAccountState = adc ? { ...baseState, agyAdcAuth: true } : baseState
  if (route === null) {
    return { ...withAdc, ...installed }
  }
  const agy = route.orcaHome ? false : route.agy
  const version = agy === 'signedIn' ? readyAntigravityHostAcpVersion() : null
  return {
    ...withAdc,
    ...installed,
    chatUsesAgy: agy === 'signedIn',
    chatAgySignedOut: agy === 'signedOut',
    ...(route.orcaHome && !recodeManaged ? { chatKeyOnAgy: true } : {}),
    ...(version ? { chatAgyVersion: version } : {})
  }
}

/** A running `agy acp` may keep the login it started with, so idle chats on agy stop and resume on
 *  the newly selected account at their next send; busy ones keep their turn (#43375). */
export function restartIdleAgyChats(target: AntigravityAccountTarget): void {
  if (target.runtime !== 'host') {
    return
  }
  // The cached answer vouched for the previous login.
  forgetAntigravityHostAcpChecks()
  // Retire pooled agy-login shared servers so idle ones stop immediately instead of lingering 60s
  // and reopened chats never land on an old-login process.
  retireAgySharedServers('all')
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return
  }
  for (const id of host.loadedSessionIds()) {
    const home =
      host.sessionAgent(id) === 'antigravity' ? host.childAccountHome(id, true) : undefined
    // Orca's homes use agy's Google login too (Enterprise, the retired server's chats).
    if (home && (isAntigravityHostAccountHome(home) || isAntigravityAgyOrcaAccountHome(home))) {
      void host.releaseIdleSession(id, true).catch((error: unknown) => {
        console.warn('[antigravity] an idle chat kept the previous account:', error)
      })
    }
  }
}

/** Retires pooled shared servers and idle chats still pinned to a removed host account without
 *  disturbing chats or servers already running on the selected account. */
export function evictRemovedAgyAccount<T>(
  target: AntigravityAccountTarget,
  accountId: string,
  state: T
): T {
  if (target.runtime !== 'host') {
    return state
  }
  AGY_HOST_SELECTION.noteRemoved(accountId)
  retireAgySharedServers({ accountKey: accountId })
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return state
  }
  for (const id of host.loadedSessionIds()) {
    if (host.reads.childAccountKey(id) === accountId && host.sessionAgent(id) === 'antigravity') {
      void host.releaseIdleSession(id, true, accountId).catch((error: unknown) => {
        console.warn('[antigravity] an idle chat kept the removed account:', error)
      })
    }
  }
  return state
}
