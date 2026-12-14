// Trusted workspace, bot-home, and own-session scratch roots for a bot/worker session (never profile-wide attachments).
import { join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { botsRootFolder } from '../bots/bot-home'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { nativeChatScratchFolderFor } from '../native-chat/conversation-files/native-chat-scratch-folder'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

/** Trusted roots for a verified bot/worker session; excludes profile-wide `agent-session-attachments`. */
export function resolveBotAllowedFileRoots(
  runtime: Pick<OrcaRuntimeService, 'listFolderWorkspaces' | 'listRepos'>,
  bot: Pick<Bot, 'folder' | 'folderWorkspaceId'>,
  callerSessionId: string,
  botSessionId: string
): string[] {
  const roots = new Set<string>()
  const folders = runtime.listFolderWorkspaces?.() ?? []
  const botFolder = folders.find((entry) => entry.id === bot.folderWorkspaceId)
  if (botFolder?.folderPath) {
    roots.add(botFolder.folderPath)
  }
  if (bot.folder) {
    try {
      roots.add(join(botsRootFolder(), bot.folder))
    } catch {
      // Ignore if bots root is unavailable in test stubs.
    }
  }
  const store = getStructuredAgentSessionHost()?.deps?.store
  for (const sessionId of new Set([callerSessionId, botSessionId])) {
    const location = store?.getConversation(sessionId)?.location
    if (location?.workspaceKind === 'folder') {
      const folder = folders.find(
        (entry) =>
          folderWorkspaceKey(entry.id) === location.workspaceId || entry.id === location.workspaceId
      )
      if (folder?.folderPath) {
        roots.add(folder.folderPath)
      }
    } else if (location?.workspaceKind === 'git-worktree') {
      const sep = location.workspaceId.indexOf('::')
      if (sep > 0) {
        const repoId = location.workspaceId.slice(0, sep)
        const wtPath = location.workspaceId.slice(sep + 2)
        const repos = runtime.listRepos?.() ?? []
        if (wtPath && (repos.length === 0 || repos.some((r) => r.id === repoId))) {
          roots.add(wtPath)
        }
      }
    }
    try {
      roots.add(nativeChatScratchFolderFor(getProfileUserDataPath(), sessionId))
    } catch {
      // Ignore if profile userData path is unavailable in minimal unit tests.
    }
  }
  return [...roots]
}
