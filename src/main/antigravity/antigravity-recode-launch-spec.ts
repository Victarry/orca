// Recode external-storage specialization of Antigravity's ACP launch spec.

import { lstat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { AcpHostSpecResolutionInput, AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { resolveAcpLaunchCommand } from '../acp/launch/acp-launch-command'
import { AcpListingRefused } from '../acp/discovery/acp-listing-account'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp/acp-dialects/antigravity-dialect'
import { antigravityOrcaHomeFolder } from './antigravity-agy-orca-home'
import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import {
  antigravityCanonicalPaths,
  isRecodeAntigravityHost,
  RECODE_COPY_UNSUPPORTED_MESSAGE,
  RECODE_MODEL_DISCOVERY_UNSUPPORTED_MESSAGE,
  RECODE_ORCA_HOME_UNSUPPORTED_MESSAGE,
  RECODE_SLOT_ONLY_CONVERSATION_MESSAGE
} from './antigravity-external-store'
import { antigravityHostAccountHome, isAntigravityHostAccountHome } from './antigravity-host-acp'
import { resolveAntigravitySessionSlot } from './antigravity-session-store'

/** Read-only check: true when a resumed conversation exists only in an Orca per-chat slot. */
export async function isSlotOnlyAntigravityConversation(input: {
  dataDirectory: string
  sessionId: string
  homeDir: string
  resumeNativeId: string
}): Promise<boolean> {
  if (!isSafeAntigravityConversationId(input.resumeNativeId)) {
    return false
  }
  const { canonicalGeminiDir, canonicalAppDataDir } = antigravityCanonicalPaths(input.homeDir)
  const { slotDir } = resolveAntigravitySessionSlot(
    input.dataDirectory,
    input.sessionId,
    canonicalGeminiDir
  )
  const dbName = `${input.resumeNativeId}.db`
  const [slotDb, slotMigrating, canonicalDb] = await Promise.all([
    lstat(join(slotDir, 'conversations', dbName))
      .then((entry) => entry.isFile())
      .catch(() => false),
    lstat(join(slotDir, 'conversations', `${dbName}.migrating`))
      .then(() => true)
      .catch(() => false),
    lstat(join(canonicalAppDataDir, 'conversations', dbName))
      .then((entry) => entry.isFile())
      .catch(() => false)
  ])
  return slotDb && !slotMigrating && !canonicalDb
}

export function createAntigravityRecodeLaunchSpec(
  standardHostSpec: AcpLaunchSpec,
  scrubHostEnvironment: (env: Record<string, string>, inherited: NodeJS.ProcessEnv) => string[]
): AcpLaunchSpec {
  return {
    ...standardHostSpec,
    readsAntigravityChatAuth: false,
    dialectForAuth: undefined,
    authMethod: undefined,
    authMethodBeforeSession: undefined,
    scrubEnvironment: (env, inherited) => scrubHostEnvironment(env, inherited),
    dialect: { ...ANTIGRAVITY_ACP_DIALECT, signInAccount: 'system' },
    prepareSessionStore: undefined,
    prepareCopyStore: undefined,
    copyUnsupportedReason: RECODE_COPY_UNSUPPORTED_MESSAGE,
    modelDiscovery: {
      kind: 'unavailable',
      reason: RECODE_MODEL_DISCOVERY_UNSUPPORTED_MESSAGE
    },
    textTaskHome: () => null,
    launchAccount: undefined,
    resolveHostSpec: undefined,
    account: {
      pin: { accountHomeVariable: 'GEMINI_HOME' },
      resolve: async ({ launchEnv }) => antigravityHostAccountHome(antigravityUserHome(launchEnv)),
      environment: (home, env) => {
        if (!isAntigravityHostAccountHome(home)) {
          throw new Error(RECODE_ORCA_HOME_UNSUPPORTED_MESSAGE)
        }
        return env
      },
      // Inherit Recode's externally managed identity without touching Google accounts or auth files.
      prepare: async () => ({ foreign: true as const })
    }
  }
}

function createAntigravityRecodeRejectionSpec(
  recodeSpec: AcpLaunchSpec,
  message: string
): AcpLaunchSpec {
  return {
    ...recodeSpec,
    account: {
      ...recodeSpec.account,
      environment: (_home, env) => env,
      prepare: async (_env, _config, _assertCurrent, purpose) => {
        if (purpose === 'listing') {
          throw new AcpListingRefused(message)
        }
        throw new Error(message)
      }
    }
  }
}

function resolveExecutableForRecodeCheck(
  standardHostSpec: AcpLaunchSpec,
  input: AcpHostSpecResolutionInput,
  homeDir: string
): string | undefined {
  try {
    const resolved = resolveAcpLaunchCommand(standardHostSpec, input.env, {
      commandSettings: input.commandSettings,
      resolveCommand: input.resolveCommand,
      homePath: homeDir,
      dataDirectory: input.dataDirectory
    })
    return isAbsolute(resolved.command) ? resolved.command : undefined
  } catch {
    return undefined
  }
}

/** Branches to Recode external storage before account preparation, auth overrides, or slot hooks. */
export async function resolveAntigravityHostSpec(
  input: AcpHostSpecResolutionInput,
  specs: {
    standardHostSpec: AcpLaunchSpec
    recodeSpec: AcpLaunchSpec
  }
): Promise<AcpLaunchSpec | undefined> {
  const homeDir =
    (process.platform === 'win32'
      ? input.env.USERPROFILE || input.env.HOME
      : input.env.HOME || input.env.USERPROFILE) ||
    input.homePath ||
    antigravityUserHome(input.env)
  const executablePath = resolveExecutableForRecodeCheck(specs.standardHostSpec, input, homeDir)
  if (!(await isRecodeAntigravityHost({ executablePath, homeDir }))) {
    return undefined
  }
  if (antigravityOrcaHomeFolder(input.accountHome) !== null) {
    return createAntigravityRecodeRejectionSpec(
      specs.recodeSpec,
      RECODE_ORCA_HOME_UNSUPPORTED_MESSAGE
    )
  }
  if (
    input.chat &&
    input.dataDirectory &&
    input.resumeNativeId &&
    (await isSlotOnlyAntigravityConversation({
      dataDirectory: input.dataDirectory,
      sessionId: input.chat,
      homeDir,
      resumeNativeId: input.resumeNativeId
    }))
  ) {
    return createAntigravityRecodeRejectionSpec(
      specs.recodeSpec,
      RECODE_SLOT_ONLY_CONVERSATION_MESSAGE
    )
  }
  return specs.recodeSpec
}

export function createAntigravityRecodeHostSpecResolver(
  standardHostSpec: AcpLaunchSpec,
  scrubHostEnvironment: (env: Record<string, string>, inherited: NodeJS.ProcessEnv) => string[]
): NonNullable<AcpLaunchSpec['resolveHostSpec']> {
  const recodeSpec = createAntigravityRecodeLaunchSpec(standardHostSpec, scrubHostEnvironment)
  return (input) => resolveAntigravityHostSpec(input, { standardHostSpec, recodeSpec })
}
