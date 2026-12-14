// Recode external-storage specialization of Antigravity's ACP launch spec.

import { requireLegacyAgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AcpHostSpecResolutionInput, AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { AcpListingRefused } from '../acp/discovery/acp-listing-account'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp/acp-dialects/antigravity-dialect'
import { antigravityOrcaHomeFolder } from './antigravity-agy-orca-home'
import { agySessionModelDiscovery } from './agy-session-model-discovery'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import {
  isRecodeAntigravityHost,
  RECODE_COPY_UNSUPPORTED_MESSAGE,
  RECODE_ORCA_HOME_UNSUPPORTED_MESSAGE,
  RECODE_SLOT_ONLY_CONVERSATION_MESSAGE,
  type AntigravityStoreOwner
} from './antigravity-external-store'
import { antigravityHostAccountHome, isAntigravityHostAccountHome } from './antigravity-host-acp'
import { scrubAntigravityRecodeEnvironment } from './antigravity-host-store-owner'
import { parseAgyModelListing } from './antigravity-model-listing'
import { createAntigravitySessionStoreHooks } from './antigravity-session-store-hooks'
import { isSlotOnlyAntigravityConversation, readPathEnv } from './antigravity-store-resolution'

export { isSlotOnlyAntigravityConversation }

export type StandardAntigravityHostAccountPreparer = (options: {
  executablePath?: string | null
  resolvedOwner: AntigravityStoreOwner
}) => AcpLaunchSpec['account']['prepare']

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
    scrubEnvironment: (env, inherited) => [
      ...new Set([
        ...scrubHostEnvironment(env, inherited),
        ...scrubAntigravityRecodeEnvironment(env, inherited)
      ])
    ],
    dialect: { ...ANTIGRAVITY_ACP_DIALECT, signInAccount: 'system' },
    prepareSessionStore: undefined,
    prepareCopyStore: undefined,
    copyUnsupportedReason: RECODE_COPY_UNSUPPORTED_MESSAGE,
    // Query `agy models` directly (no session/new, no --gemini-dir/--app-data-dir) for cold pickers.
    modelDiscovery: {
      kind: 'command',
      args: ['models'],
      parse: parseAgyModelListing,
      listingNamesConfiguredModel: false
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
    modelDiscovery: { kind: 'unavailable', reason: message },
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

function bindStandardAntigravityLaunchSpec(
  accountSpec: AcpLaunchSpec,
  accountHome: AcpHostSpecResolutionInput['accountHome'],
  executablePath: string | null | undefined,
  prepareStandardHostAccount?: StandardAntigravityHostAccountPreparer
): AcpLaunchSpec {
  const pinnedHome =
    antigravityOrcaHomeFolder(accountHome) !== null
      ? requireLegacyAgentSessionAccountHome(accountHome).path
      : undefined
  return {
    ...accountSpec,
    resolveHostSpec: undefined,
    ...createAntigravitySessionStoreHooks({ resolvedOwner: 'standard', executablePath }),
    modelDiscovery: agySessionModelDiscovery(pinnedHome, {
      resolvedOwner: 'standard',
      executablePath
    }),
    account:
      pinnedHome === undefined && prepareStandardHostAccount
        ? {
            ...accountSpec.account,
            prepare: prepareStandardHostAccount({ executablePath, resolvedOwner: 'standard' })
          }
        : accountSpec.account
  }
}

/** Branches to Recode external storage before account preparation, auth overrides, or slot hooks. */
export async function resolveAntigravityHostSpec(
  input: AcpHostSpecResolutionInput,
  specs: {
    standardHostSpec: AcpLaunchSpec
    recodeSpec: AcpLaunchSpec
    prepareStandardHostAccount?: StandardAntigravityHostAccountPreparer
  }
): Promise<AcpLaunchSpec> {
  const homeDir =
    (process.platform === 'win32'
      ? input.env.USERPROFILE || input.env.HOME
      : input.env.HOME || input.env.USERPROFILE) ||
    input.homePath ||
    antigravityUserHome(input.env)
  const executablePath = input.executablePath
  if (
    !(await isRecodeAntigravityHost({
      executablePath,
      homeDir,
      searchPath: readPathEnv(input.env)
    }))
  ) {
    return bindStandardAntigravityLaunchSpec(
      input.accountSpec ?? specs.standardHostSpec,
      input.accountHome,
      executablePath,
      specs.prepareStandardHostAccount
    )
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
  scrubHostEnvironment: (env: Record<string, string>, inherited: NodeJS.ProcessEnv) => string[],
  prepareStandardHostAccount?: StandardAntigravityHostAccountPreparer
): NonNullable<AcpLaunchSpec['resolveHostSpec']> {
  const recodeSpec = createAntigravityRecodeLaunchSpec(standardHostSpec, scrubHostEnvironment)
  return (input) =>
    resolveAntigravityHostSpec(input, {
      standardHostSpec,
      recodeSpec,
      prepareStandardHostAccount
    })
}
