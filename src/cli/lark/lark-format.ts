// Human-readable output formatters for `orca lark` CLI subcommands.
import type {
  LarkCliChatsResult,
  LarkCliReactResult,
  LarkCliReadResult,
  LarkCliSendResult,
  LarkCliStatusResult
} from '../../shared/rpc-contract/bots-lark-cli-params'

export function formatLarkStatus(result: LarkCliStatusResult): string {
  const lines = [`Bot: ${result.bot.name} (${result.bot.id})`]
  if (result.apps.length === 0) {
    lines.push('No Feishu / Lark apps connected.')
    return lines.join('\n')
  }
  for (const app of result.apps) {
    const owner = app.ownerOpenId
      ? `owner=${app.ownerOpenId}${app.ownerName ? ` (${app.ownerName})` : ''}`
      : app.pendingPairing
        ? 'owner=pending-pairing'
        : 'owner=unpaired'
    const groupMsg = app.groupMsgStatus ? ` groupMsg=${app.groupMsgStatus}` : ''
    const autoReply =
      app.autoReplyChatIds && app.autoReplyChatIds.length > 0
        ? ` autoReply=${app.autoReplyChatIds.join(',')}`
        : ' autoReply=none'
    lines.push(`- ${app.appId} [${app.region}] ws=${app.wsState} ${owner}${groupMsg}${autoReply}`)
  }
  return lines.join('\n')
}

export function formatLarkChats(result: LarkCliChatsResult): string {
  const lines: string[] = [`Feishu / Lark targets for ${result.bot}:`]
  if (result.owners.length > 0) {
    lines.push('Owner:')
    for (const owner of result.owners) {
      lines.push(`  owner  ${owner.name} (${owner.openId})  [${owner.ref}]`)
    }
  }
  if (result.chats.length > 0) {
    lines.push('Chats:')
    for (const chat of result.chats) {
      const autoReplyTag = chat.autoReply ? '  [auto-reply]' : ''
      lines.push(`  ${chat.chatId}  ${chat.name}  [${chat.ref}]${autoReplyTag}`)
    }
  }
  if (result.threads.length > 0) {
    lines.push('Known threads:')
    for (const thread of result.threads) {
      lines.push(`  ${thread.threadId}  chat=${thread.chatId} root=${thread.rootMessageId}`)
    }
  }
  if (result.owners.length === 0 && result.chats.length === 0 && result.threads.length === 0) {
    lines.push('  No matching targets found.')
  }
  return lines.join('\n')
}

export function formatLarkRead(result: LarkCliReadResult): string {
  const header = `Messages in ${result.containerIdType} ${result.containerId} (${result.appId}):`
  if (result.messages.length === 0) {
    return `${header}\n  (no messages)`
  }
  const lines = [header]
  for (const msg of result.messages) {
    const who = msg.senderId ?? msg.senderType ?? 'unknown'
    const attach = msg.attachmentCount > 0 ? ` [${msg.attachmentCount} attachment(s)]` : ''
    const preview = msg.text.replace(/\s+/g, ' ').trim() || `<${msg.msgType}>`
    lines.push(`  ${msg.messageId}  ${who}: ${preview}${attach}`)
  }
  if (result.hasMore) {
    lines.push('  (more messages available)')
  }
  return lines.join('\n')
}

export function formatLarkSend(result: LarkCliSendResult): string {
  const parts = [`Sent to ${result.target} (${result.appId}).`]
  if (result.messageIds.length > 0) {
    parts.push(`Message IDs: ${result.messageIds.join(', ')}`)
  }
  if (result.truncatedToReplyMd) {
    parts.push('Long message exceeded 24 KB; attached full text as reply.md.')
  }
  if (result.uploadedFiles.length > 0) {
    const summary = result.uploadedFiles.map((file) => `${file.fileName} (${file.kind})`).join(', ')
    parts.push(`Attachments: ${summary}`)
  }
  return parts.join('\n')
}

export function formatLarkReact(result: LarkCliReactResult): string {
  return `Reacted ${result.emojiType} on ${result.messageId} (${result.appId}).`
}
