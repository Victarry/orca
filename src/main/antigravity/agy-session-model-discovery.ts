import { join } from 'node:path'
import type { AcpSessionModelDiscovery } from '../acp/discovery/acp-model-discovery-policy'
import {
  agentArgTerminatorIndex,
  removeAgentArgOption
} from '../../shared/agent-session/options/launch/agent-session-option-agent-args'
import { agyDiscoveryFolder, agyDiscoveryHomeArgs } from './agy-discovery-home'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import { savedChatAuthIsPersonal, savedChatAuthOverridesAgyHost } from './antigravity-chat-route'
import {
  isRecodeAntigravityHost,
  RECODE_MODEL_DISCOVERY_UNSUPPORTED_MESSAGE,
  type AntigravityStoreOwner
} from './antigravity-external-store'
import { readPathEnv } from './antigravity-store-resolution'

const AGY_DIR_OPTIONS = [
  '--gemini-dir',
  '--gemini_dir',
  '-gemini-dir',
  '-gemini_dir',
  '--app-data-dir',
  '--app_data_dir',
  '-app-data-dir',
  '-app_data_dir'
] as const

/** Session-based model discovery for agy: lists in a disposable folder without touching chat history. */
export function agySessionModelDiscovery(
  pinnedHome?: string,
  storeBinding?: { resolvedOwner?: AntigravityStoreOwner; executablePath?: string | null }
): AcpSessionModelDiscovery {
  return {
    kind: 'session',
    listingNamesConfiguredModel: false,
    inPrivateFolder: true,
    listsOnDemand: true,
    createSessionFolder: agyDiscoveryFolder,
    argsInSessionFolder: async (folder, args, env, options) => {
      const userHome = antigravityUserHome(env)
      const recodeManaged =
        storeBinding?.resolvedOwner !== undefined
          ? storeBinding.resolvedOwner === 'recode'
          : await isRecodeAntigravityHost({
              executablePath: storeBinding?.executablePath,
              homeDir: userHome,
              searchPath: readPathEnv(env)
            })
      if (recodeManaged) {
        throw new Error(RECODE_MODEL_DISCOVERY_UNSUPPORTED_MESSAGE)
      }
      const kept = removeAgentArgOption('antigravity', args, AGY_DIR_OPTIONS, undefined, 'required')
      const includeUserGatewayConfig =
        options?.antigravityChatAuth === undefined
          ? undefined
          : pinnedHome !== undefined
            ? savedChatAuthIsPersonal(options.antigravityChatAuth)
            : !savedChatAuthOverridesAgyHost(options.antigravityChatAuth)
      const homeArgs = await agyDiscoveryHomeArgs(
        folder,
        pinnedHome ?? join(userHome, '.gemini'),
        includeUserGatewayConfig === undefined ? undefined : { includeUserGatewayConfig }
      )
      kept.splice(agentArgTerminatorIndex('antigravity', kept), 0, ...homeArgs)
      return kept
    },
    listsCommandsInChatFolder: true
  }
}
