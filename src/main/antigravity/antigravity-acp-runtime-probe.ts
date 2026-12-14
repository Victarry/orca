// Initialize agy from a disposable folder, to ask what it can serve without starting a chat.

import { dirname, isAbsolute } from 'node:path'
import { agyDiscoveryFolder, agyDiscoveryHomeArgs } from './agy-discovery-home'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import { isRecodeAntigravityHost, stripAntigravityDirFlags } from './antigravity-external-store'
import { scrubAntigravityRecodeEnvironment } from './antigravity-host-store-owner'
import { readPathEnv } from './antigravity-store-resolution'
import {
  createAcpAgentConnection,
  type AcpAgentConnection
} from '../acp/process/acp-agent-connection'
import { ORCA_ACP_CLIENT_INFO } from '../acp/launch/acp-client-info'
import type { InitializeResponse } from '../acp/generated/acp-protocol.generated'
import { runAgentModelCatalogSession } from '../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { waitForProviderExitUntil } from '../provider-process/provider-process-exit-deadline'

// A close can return before agy's exit is seen; a check that answered still waits for that proof.
const EXIT_PROOF_WAIT_MS = 5_000

type ProbeLaunch = {
  command: string
  args: string[]
  env: Record<string, string>
  envToDelete: string[]
}

/** What one initialize from a disposable folder settled with. */
type InitializeOutcome = {
  initialized: InitializeResponse | null
  failed: boolean
  failure: unknown
}

type ProbeHome = {
  stateDirectory: string
  homePath?: string
  sourceHome?: string
  includeUserGatewayConfig?: boolean
}

type InitializeCheck = (
  connection: AcpAgentConnection,
  initialized: InitializeResponse,
  folder: string
) => Promise<void>

async function initializeFromDisposableFolder(
  launch: ProbeLaunch,
  timeoutMs: number,
  home: ProbeHome,
  check: InitializeCheck
): Promise<InitializeOutcome> {
  const folder = await agyDiscoveryFolder(home.stateDirectory)
  let connection: AcpAgentConnection | undefined
  const outcome: InitializeOutcome = { initialized: null, failed: false, failure: null }
  try {
    const homeDir =
      home.homePath ??
      (home.sourceHome ? dirname(home.sourceHome) : antigravityUserHome(launch.env))
    const recodeManaged = await isRecodeAntigravityHost({
      executablePath: isAbsolute(launch.command) ? launch.command : null,
      homeDir,
      searchPath: readPathEnv(launch.env)
    })
    // In Recode mode, never pass --gemini-dir/--app-data-dir; pin RECODE_HOME to host and strip OWNER.
    const probeEnv = { ...launch.env }
    const recodeRemoved = recodeManaged
      ? scrubAntigravityRecodeEnvironment(probeEnv, process.env)
      : []
    const probeEnvToDelete =
      recodeRemoved.length > 0
        ? [...new Set([...launch.envToDelete, ...recodeRemoved])]
        : launch.envToDelete
    const args = recodeManaged
      ? stripAntigravityDirFlags(launch.args)
      : [
          ...launch.args,
          ...(await agyDiscoveryHomeArgs(folder.path, home.sourceHome, {
            includeUserGatewayConfig: home.includeUserGatewayConfig
          }))
        ]
    outcome.initialized = await runAgentModelCatalogSession(
      () => {
        connection = createAcpAgentConnection(
          { ...launch, args, env: probeEnv, envToDelete: probeEnvToDelete, cwd: folder.path },
          { clientInfo: ORCA_ACP_CLIENT_INFO }
        )
        return connection
      },
      async (started) => {
        const response = await started.initialize()
        await check(started, response, folder.path)
        return response
      },
      { label: 'Antigravity', timeoutMs }
    )
  } catch (error) {
    outcome.failed = true
    outcome.failure = error
  }
  if (connection && !connection.exited) {
    await waitForProviderExitUntil(connection, EXIT_PROOF_WAIT_MS)
  }
  if (connection && !connection.exited) {
    outcome.failure = new Error(
      'Its exit was not proven after the check',
      outcome.failed ? { cause: outcome.failure } : undefined
    )
    outcome.failed = true
    connection.onExit(() => void folder.remove())
  } else {
    await folder.remove()
  }
  return outcome
}

/** Initializes from a disposable folder, then runs `check` there within the same deadline; rejects
 *  unless agy's exit is proven afterwards. */
export async function initializeAntigravityAcp(
  launch: ProbeLaunch,
  timeoutMs: number,
  home: ProbeHome,
  check: InitializeCheck
): Promise<InitializeResponse> {
  const outcome = await initializeFromDisposableFolder(launch, timeoutMs, home, check)
  if (outcome.failed || !outcome.initialized) {
    throw outcome.failure
  }
  return outcome.initialized
}
