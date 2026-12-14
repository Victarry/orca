// Command-scoped flag help descriptions for `orca lark` subcommands.
const LARK_COMMON_FLAG_HELP: Record<string, string> = {
  bot: '--bot <name|id>        Target bot name or ID (defaults to the current bot or sole Feishu / Lark bot)',
  app: '--app <appId>          Feishu / Lark App ID (cli_...; required when the bot has multiple linked apps)'
}

const LARK_SCOPED_FLAG_HELP: Record<string, Record<string, string>> = {
  'lark status': {},
  'lark chats': {
    search: '--search <query>       Filter chats, owners, and threads by name or ID'
  },
  'lark read': {
    target:
      '--target <id>          Feishu / Lark chat ID (oc_...) or thread ID (omt_...); also accepted positionally',
    limit: '--limit <n>            Maximum recent messages to fetch (default 20, max 50)'
  },
  'lark send': {
    target:
      '--target <target>      Destination: owner, oc_<chatId>, omt_<threadId>, or authorized ou_<openId>; also accepted positionally',
    text: '--text <text>          Message text or Markdown body',
    'text-file': '--text-file <path|->   Read message text from a file or stdin',
    file: '--file <path>          Local file or image attachment (<= 20 MiB; repeat up to 10 files)',
    card: '--card                 Send text as a Feishu / Lark interactive Markdown card (default)',
    plain: '--plain                Send text as a plain text message instead of a card',
    'reply-to':
      '--reply-to <messageId> Reply directly to a specific message ID (om_...) in the target chat',
    title: '--title <text>         Optional heading prepended to the message or card',
    'retry-id':
      '--retry-id <id>        Reuse a previous retry ID to resume a partially failed send without duplicating sent parts'
  },
  'lark react': {
    'message-id':
      '--message-id <id>      Message ID (om_...) to react to; also accepted positionally',
    emoji:
      '--emoji <emoji>        Emoji alias (e.g. :thumbsup:) or native Lark emoji type (e.g. THUMBSUP); also accepted positionally'
  }
}

export function formatLarkFlagHelp(command: string, flag: string): string | undefined {
  const scoped = LARK_SCOPED_FLAG_HELP[command]
  if (!scoped) {
    return undefined
  }
  return scoped[flag] ?? LARK_COMMON_FLAG_HELP[flag]
}
