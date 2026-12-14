const MAX_EVIDENCE_FIELD_LENGTH = 4_096

export const ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV =
  'ORCA_ORCHESTRATION_COMPATIBILITY_HOST_KIND'
export const ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV = 'ORCA_ORCHESTRATION_COMPATIBILITY_HOST_ID'
export const ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV =
  'ORCA_ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION'
export const ORCHESTRATION_COMPATIBILITY_ATTACHMENT_ENV =
  'ORCA_ORCHESTRATION_COMPATIBILITY_ATTACHMENT'

export type OrchestrationCompatibilityHostStamp =
  | {
      kind: 'wsl'
      hostId: string
      distro: string
    }
  | {
      kind: 'ssh'
      targetId: string
      connectionIncarnation: string
      attachmentId: string
    }

export type OrchestrationCompatibilityEvidence = {
  terminalHandle?: string
  paneKey?: string
  launchToken?: string
  host?: OrchestrationCompatibilityHostStamp
  /** Injected Orca session identity is authoritative when present; dispatch resolves it and validates any declared handle against it. */
  agentSessionId?: string
  /** Host-minted per-session proof token binding RPC calls to the live session process. */
  callerToken?: string
  /** Live child spawn token matched against the session lease owner process when present. */
  spawnToken?: string
  /** Bot tool relay token cross-checked against the resolved bot on the host when present. */
  botToolsToken?: string
  /** Marker present on structured agent shells even when caller identity was stripped. */
  structuredSession?: true
  /** Optional worker dispatch ID cue carried by worker shells. */
  dispatchId?: string
}

const SECRET_KEYS = new Set([
  'launchToken',
  'callerToken',
  'spawnToken',
  'botToolsToken',
  'connectionIncarnation',
  'attachmentId',
  'compatibilityEvidence',
  'orchestrationCompatibilityEvidence',
  'ORCA_AGENT_LAUNCH_TOKEN',
  'ORCA_AGENT_SESSION_CALLER_TOKEN',
  'ORCA_AGENT_SESSION_SPAWN_TOKEN',
  'ORCA_BOT_TOOLS_TOKEN',
  ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV,
  ORCHESTRATION_COMPATIBILITY_ATTACHMENT_ENV
])

function boundedValue(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed && trimmed.length <= MAX_EVIDENCE_FIELD_LENGTH ? trimmed : undefined
}

export function readOrchestrationCompatibilityEvidence(
  env: Readonly<Record<string, string | undefined>>
): OrchestrationCompatibilityEvidence | undefined {
  const terminalHandle = boundedValue(env.ORCA_TERMINAL_HANDLE)
  const paneKey = boundedValue(env.ORCA_PANE_KEY)
  const launchToken = boundedValue(env.ORCA_AGENT_LAUNCH_TOKEN)
  const callerToken = boundedValue(env.ORCA_AGENT_SESSION_CALLER_TOKEN)
  const spawnToken = boundedValue(env.ORCA_AGENT_SESSION_SPAWN_TOKEN)
  const botToolsToken = boundedValue(env.ORCA_BOT_TOOLS_TOKEN)
  const structuredSession = boundedValue(env.ORCA_STRUCTURED_SESSION) ? (true as const) : undefined
  const dispatchId = boundedValue(env.ORCA_DISPATCH_ID)
  const host = readHostStamp(env)
  if (
    !terminalHandle &&
    !paneKey &&
    !launchToken &&
    !callerToken &&
    !spawnToken &&
    !botToolsToken &&
    !structuredSession &&
    !dispatchId &&
    !host
  ) {
    return undefined
  }
  return {
    ...(terminalHandle ? { terminalHandle } : {}),
    ...(paneKey ? { paneKey } : {}),
    ...(launchToken ? { launchToken } : {}),
    ...(callerToken ? { callerToken } : {}),
    ...(spawnToken ? { spawnToken } : {}),
    ...(botToolsToken ? { botToolsToken } : {}),
    ...(structuredSession ? { structuredSession } : {}),
    ...(dispatchId ? { dispatchId } : {}),
    ...(host ? { host } : {})
  }
}

function readHostStamp(
  env: Readonly<Record<string, string | undefined>>
): OrchestrationCompatibilityHostStamp | undefined {
  const kind = boundedValue(env[ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV])
  const hostId = boundedValue(env[ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV])
  const incarnation = boundedValue(env[ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV])
  const attachment = boundedValue(env[ORCHESTRATION_COMPATIBILITY_ATTACHMENT_ENV])
  if (kind === 'wsl' && hostId && incarnation) {
    return { kind, hostId, distro: incarnation }
  }
  if (kind === 'ssh' && hostId && incarnation && attachment) {
    return {
      kind,
      targetId: hostId,
      connectionIncarnation: incarnation,
      attachmentId: attachment
    }
  }
  return undefined
}

export function redactOrchestrationCompatibilitySecrets(value: unknown): unknown {
  return redactValue(value, new WeakSet<object>())
}

function redactValue(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value !== 'object' || value === null) {
    return value
  }
  if (seen.has(value)) {
    return '[circular]'
  }
  seen.add(value)
  if (Array.isArray(value)) {
    return value.map((entry) => redactValue(entry, seen))
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      SECRET_KEYS.has(key) ? '[redacted]' : redactValue(entry, seen)
    ])
  )
}
