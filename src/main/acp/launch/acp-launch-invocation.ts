// What a chat's or probe's launch runs, and what resolving it reads.
import { isAbsolute } from 'node:path'
import {
  assertStructuredAgentResolutionCurrent,
  type StructuredAgentCommand,
  type StructuredAgentCommandSettings,
  type StructuredAgentResolutionOperation
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { overlayLaunchEnvironment } from '../../../shared/shell/launch/environment-overlay'
import type { StructuredAgentLaunchBasis } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { withoutCallerIdentity } from '../../runtime/agent-session/environment/structured-session-child-env'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  antigravityChatAuthEnvironment,
  launchAntigravityChatAuth
} from '../../antigravity/antigravity-chat-auth-environment'
import { keptRunningProviderRelayPid } from '../../provider-relay/app-provider-relays'
import { acpSpecRelays } from '../process/acp-relay-work-markers'
import { acpLaunchSpecForAccount } from './acp-launch-command'
import type { AcpKeptLaunch, AcpLaunchSpec } from './acp-launch-contract'
import type { AcpStructuredLaunchPartDeps } from './acp-structured-launch-resolution'

export type AcpHostSpecResolutionInput = {
  accountHome: AgentSessionAccountHome
  /** Account-selected spec prior to host specialization. */
  accountSpec?: AcpLaunchSpec
  /** Launch environment after per-agent overlays (host OWNER env is still read only from process.env). */
  env: Readonly<Record<string, string>>
  /** Executable resolved once for this launch (`null` when not found on PATH/install dirs). */
  executablePath?: string | null
  homePath?: string
  dataDirectory: string
  chat?: string
  resumeNativeId?: string
  commandSettings?: AcpLaunchSettings
  resolveCommand?: AcpStructuredLaunchPartDeps['resolveCommand']
}

export function runAcpLaunchCommandWithKept(
  spec: AcpLaunchSpec,
  chat: string | undefined,
  resolve: () => StructuredAgentCommand & { version?: string }
): StructuredAgentCommand & { version?: string; kept?: AcpKeptLaunch } {
  const kept =
    chat !== undefined && acpSpecRelays(spec) && keptRunningProviderRelayPid(chat) !== null
  try {
    return { ...resolve(), ...(kept ? { kept: 'running' } : {}) }
  } catch (error) {
    if (!kept) {
      throw error
    }
    return { command: spec.command, prefixArgs: [], kept: 'only' }
  }
}

export async function resolveAcpHostSpec(
  agentSpec: AcpLaunchSpec,
  accountHome: AgentSessionAccountHome,
  env: Readonly<Record<string, string>>,
  deps: Pick<
    AcpLaunchInvocationDeps,
    'operation' | 'chat' | 'resumeNativeId' | 'homePath' | 'dataDirectory' | 'resolveCommand'
  >,
  commandSettings: AcpLaunchSettings | undefined,
  resolveCommand: (
    spec: AcpLaunchSpec
  ) => StructuredAgentCommand & { version?: string; kept?: AcpKeptLaunch }
): Promise<{
  spec: AcpLaunchSpec
  command?: StructuredAgentCommand & { version?: string; kept?: AcpKeptLaunch }
}> {
  const accountSpec = acpLaunchSpecForAccount(agentSpec, accountHome)
  if (!accountSpec.resolveHostSpec) {
    return { spec: accountSpec }
  }
  const command = resolveCommand(accountSpec)
  const resolved = await accountSpec.resolveHostSpec({
    accountHome,
    accountSpec,
    env,
    executablePath: isAbsolute(command.command) ? command.command : null,
    homePath: deps.homePath,
    dataDirectory: deps.dataDirectory,
    chat: deps.chat,
    resumeNativeId: deps.resumeNativeId,
    commandSettings,
    resolveCommand: deps.resolveCommand
  })
  assertStructuredAgentResolutionCurrent(deps.operation)
  return { spec: resolved ?? accountSpec, command }
}

export async function finalizeAcpInvocationEnv(
  baseSpec: AcpLaunchSpec,
  accountHome: AgentSessionAccountHome,
  overlaid: Record<string, string>,
  deps: Pick<AcpLaunchInvocationDeps, 'operation' | 'inheritedEnv'>,
  commandSettings: AcpLaunchSettings | undefined,
  hostCommand?: StructuredAgentCommand
) {
  const env: Record<string, string> = baseSpec.account.environment(accountHome, overlaid)
  const auth = launchAntigravityChatAuth(baseSpec, commandSettings?.antigravityChatAuth)
  const spec = baseSpec.dialectForAuth
    ? { ...baseSpec, dialect: baseSpec.dialectForAuth(auth) }
    : baseSpec
  const scrubbed = spec.scrubEnvironment?.(env, deps.inheritedEnv ?? process.env, auth) ?? []
  const authEnv = auth
    ? await antigravityChatAuthEnvironment(auth, env, {
        executablePath: hostCommand
          ? isAbsolute(hostCommand.command)
            ? hostCommand.command
            : null
          : undefined
      })
    : undefined
  if (auth) {
    assertStructuredAgentResolutionCurrent(deps.operation)
  }
  const resolved = overlayLaunchEnvironment(
    { env, envToDelete: scrubbed },
    process.platform,
    authEnv,
    spec.env
  )
  return { ...resolved, spec, ...(auth ? { antigravityChatAuth: auth } : {}) }
}

export type AcpLaunchSettings = StructuredAgentCommandSettings &
  Partial<Pick<GlobalSettings, 'antigravityChatAuth'>>

export type AcpLaunchInvocationDeps = {
  operation?: StructuredAgentResolutionOperation
  /** Reread per acquisition. */
  resolveEnvironment: () => Promise<Record<string, string>>
  resolveLaunchEnv?: (agent: string) => Record<string, string>
  /** Reread per acquisition; absent uses the stock command. */
  resolveCommandSettings?: () => AcpLaunchSettings
  /** Optional environment refresh after a missing-program lookup. */
  refreshEnvironmentAfterMiss?: (askedAt: number) => Promise<void>
  /** Resolves relative PATH entries against the launch directory. */
  resolveWorkingDirectory?: () => Promise<string> | string
  /** The chat launching: one whose agent the terminal host kept reattaches without its program. */
  chat?: string
  /** Optional provider conversation ID being resumed, for read-only storage compatibility checks. */
  resumeNativeId?: string
} & Pick<
  AcpStructuredLaunchPartDeps,
  'resolveCommand' | 'homePath' | 'inheritedEnv' | 'dataDirectory'
>

/** What a launch runs, and the spec of the backend the account home pins. */
export type AcpLaunchInvocation = StructuredAgentCommand & {
  /** The managed release's version, when the launch runs one. */
  version?: string
  kept?: AcpKeptLaunch
  env: Record<string, string>
  envToDelete: string[]
  spec: AcpLaunchSpec
  antigravityChatAuth?: AntigravityChatAuthConfig
}

/** The working directory a launch's process spawns in; see `AcpLaunchSpec.processCwd`. */
export async function acpProcessCwd(launch: {
  spec: Pick<AcpLaunchSpec, 'processCwd'>
  cwd: string
  env: Readonly<Record<string, string | undefined>>
}): Promise<string> {
  return (await launch.spec.processCwd?.({ cwd: launch.cwd, env: launch.env })) ?? launch.cwd
}

/** Resolves user launch overrides (filtered user args and fullAccess under `own`), gated off for read-only/tool-free runs. */
export async function resolveAcpLaunchUserOverrides(
  invocation: Pick<AcpLaunchInvocation, 'spec' | 'env' | 'kept'>,
  basis: Pick<StructuredAgentLaunchBasis, 'permissionMode' | 'readOnly' | 'toolFree'> & {
    record: Pick<StructuredAgentLaunchBasis['record'], 'launchArgs'>
  },
  resolveLaunchArgs?: () => Promise<string[]> | string[],
  cwd?: string
): Promise<{
  userArgs: string[]
  kept: AcpKeptLaunch | undefined
  fullAccess: boolean
  allowUserOverrides: boolean
}> {
  const { spec, env } = invocation
  const allowUserOverrides = !basis.readOnly && !basis.toolFree
  let { kept } = invocation
  let userArgs: string[] = []
  if (allowUserOverrides && kept !== 'only' && spec.userLaunchArgs) {
    try {
      const raw = resolveLaunchArgs ? await resolveLaunchArgs() : (basis.record.launchArgs ?? [])
      userArgs = spec.userLaunchArgs(raw, env, cwd)
    } catch (error) {
      if (!kept) {
        throw error
      }
      kept = 'only'
    }
  }
  const fullAccess =
    allowUserOverrides &&
    (basis.permissionMode === 'full-access' ||
      (basis.permissionMode === 'own' &&
        (await spec.ownPermissionGrantsFullAccess?.(env)) === true))
  return { userArgs, kept, fullAccess, allowUserOverrides }
}

/** The environment a launch's process gets; see `AcpLaunchSpec.sharedToolProcess`. */
export function acpProcessEnvironment(launch: {
  spec: AcpLaunchSpec
  env: Record<string, string>
  envToDelete: string[]
}): { env: Record<string, string>; envToDelete: string[] } {
  return launch.spec.sharedToolProcess
    ? withoutCallerIdentity(launch.env, launch.envToDelete)
    : { env: launch.env, envToDelete: launch.envToDelete }
}
