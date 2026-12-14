import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const LARK_BASE_FLAGS = [...GLOBAL_FLAGS, 'bot', 'app']

export const LARK_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['lark', 'status'],
    summary: 'Show Feishu / Lark connection status for this bot',
    usage: 'orca lark status [--bot <name|id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot'],
    notes: ['Returns safe app connection status (never exposes owner pairing codes).'],
    examples: ['orca lark status', 'orca lark status --bot ops --json']
  },
  {
    path: ['lark', 'chats'],
    summary: 'List Feishu / Lark owner target, joined chats, and known threads',
    usage: 'orca lark chats [--search <query>] [--app <appId>] [--bot <name|id>] [--json]',
    allowedFlags: [...LARK_BASE_FLAGS, 'search'],
    notes: ['Pass --app <appId> to filter to a single Feishu / Lark Custom App.'],
    examples: ['orca lark chats', 'orca lark chats --search release --json']
  },
  {
    path: ['lark', 'read'],
    summary: 'Read recent messages in a Feishu / Lark chat or thread',
    usage:
      'orca lark read <chatId|threadId> [--limit <n>] [--app <appId>] [--bot <name|id>] [--json]',
    allowedFlags: [...LARK_BASE_FLAGS, 'target', 'limit'],
    positionalArgs: ['target'],
    notes: [
      'Fetches the newest messages (ByCreateTimeDesc) and displays them in chronological order.'
    ],
    examples: ['orca lark read oc_123456 --limit 10', 'orca lark read omt_123456 --json']
  },
  {
    path: ['lark', 'send'],
    summary: 'Send a proactive message or file attachment to Feishu / Lark',
    usage:
      'orca lark send <target> (--text <str> | --text-file <path|-> | --file <path>...) [--card | --plain] [--reply-to <messageId>] [--title <str>] [--retry-id <id>] [--app <appId>] [--bot <name|id>] [--json]',
    allowedFlags: [
      ...LARK_BASE_FLAGS,
      'target',
      'text',
      'text-file',
      'file',
      'card',
      'plain',
      'reply-to',
      'title',
      'retry-id'
    ],
    repeatableFlags: ['file'],
    booleanFlags: ['card', 'plain'],
    positionalArgs: ['target'],
    notes: [
      'Attachments are validated locally (no symlinks, non-empty, <= 20 MiB) and uploaded directly to the host.',
      'Images <= 10 MiB send as image messages; 10–20 MiB images and other files send as file attachments.'
    ],
    examples: [
      "orca lark send owner --text 'Deploy succeeded'",
      'orca lark send oc_123456 --text-file report.md --file chart.png',
      "orca lark send omt_123456 --plain --text 'Follow-up note'"
    ]
  },
  {
    path: ['lark', 'react'],
    summary: 'Add an emoji reaction to a Feishu / Lark message',
    usage: 'orca lark react <messageId> <emoji> [--app <appId>] [--bot <name|id>] [--json]',
    allowedFlags: [...LARK_BASE_FLAGS, 'message-id', 'emoji'],
    positionalArgs: ['message-id', 'emoji'],
    examples: ['orca lark react om_123456 :thumbsup:', 'orca lark react om_123456 THUMBSUP --json']
  }
]
