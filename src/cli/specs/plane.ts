import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const SITE_FLAGS = [...GLOBAL_FLAGS, 'site']

export const PLANE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['plane', 'connection'],
    summary: 'List saved self-hosted Plane site connections',
    usage: 'orca plane connection [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    examples: ['orca plane connection', 'orca plane connection --json']
  },
  {
    path: ['plane', 'connection', 'add'],
    summary: 'Connect a self-hosted Plane workspace',
    usage:
      'orca plane connection add --base-url <url> --workspace <slug> (--api-key <key> | --api-key-file <path>) [--name <displayName>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'base-url', 'workspace', 'api-key', 'api-key-file', 'name'],
    examples: [
      'orca plane connection add --base-url http://172.27.133.112:18880 --workspace agentic-rl-dev --api-key-file ~/.config/agentic-rl-dev/plane/api-key'
    ]
  },
  {
    path: ['plane', 'connection', 'remove'],
    aliases: [['plane', 'connection', 'rm']],
    summary: 'Remove a saved Plane site connection',
    usage: 'orca plane connection remove [--site <id>] [--json]',
    allowedFlags: SITE_FLAGS,
    examples: ['orca plane connection remove --site <id>']
  },
  {
    path: ['plane', 'connection', 'test'],
    summary: 'Verify connectivity to a connected Plane site',
    usage: 'orca plane connection test [--site <id>] [--json]',
    allowedFlags: SITE_FLAGS,
    examples: ['orca plane connection test']
  },
  {
    path: ['plane', 'connection', 'select'],
    summary: 'Select the default Plane site',
    usage: 'orca plane connection select <siteId> [--json]',
    allowedFlags: SITE_FLAGS,
    positionalArgs: ['site'],
    examples: ['orca plane connection select <siteId>']
  },
  {
    path: ['plane', 'projects'],
    summary: 'List Plane projects and their identifiers',
    usage: 'orca plane projects [--site <id>] [--json]',
    allowedFlags: SITE_FLAGS,
    examples: ['orca plane projects', 'orca plane projects --json']
  },
  {
    path: ['plane', 'list'],
    summary: 'List Plane issues across projects',
    usage:
      'orca plane list [--project <idOrKey>] [--state <nameOrGroup>] [--search <query>] [--limit <n>] [--site <id>] [--json]',
    allowedFlags: [...SITE_FLAGS, 'project', 'state', 'search', 'limit'],
    examples: [
      'orca plane list --project VIC',
      'orca plane list --project VIC --state "In Progress" --json'
    ]
  },
  {
    path: ['plane', 'issue'],
    summary: 'Read a Plane issue and its comments',
    usage: 'orca plane issue <key-or-url> [--site <id>] [--json]',
    allowedFlags: [...SITE_FLAGS, 'issue'],
    positionalArgs: ['issue'],
    examples: ['orca plane issue VIC-301', 'orca plane issue VIC-301 --json']
  },
  {
    path: ['plane', 'create'],
    summary: 'Create a Plane issue',
    usage:
      'orca plane create --project <idOrKey> --title <text> [--description <text> | --description-file <path>] [--priority urgent|high|medium|low|none] [--state <name>] [--label <name>...] [--site <id>] [--json]',
    allowedFlags: [
      ...SITE_FLAGS,
      'project',
      'title',
      'description',
      'description-file',
      'priority',
      'state',
      'label'
    ],
    repeatableFlags: ['label'],
    examples: ['orca plane create --project VIC --title "Add Plane integration" --priority high']
  },
  {
    path: ['plane', 'status', 'list'],
    summary: 'List workflow states for a Plane project or issue',
    usage: 'orca plane status list <project-or-issue> [--site <id>] [--json]',
    allowedFlags: [...SITE_FLAGS, 'target'],
    positionalArgs: ['target'],
    examples: ['orca plane status list VIC', 'orca plane status list VIC-301']
  },
  {
    path: ['plane', 'status', 'set'],
    summary: 'Update the workflow state of a Plane issue',
    usage: 'orca plane status set <key-or-url> <state> [--site <id>] [--json]',
    allowedFlags: [...SITE_FLAGS, 'issue', 'state', 'to'],
    positionalArgs: ['issue', 'state'],
    examples: ['orca plane status set VIC-301 "In Progress"', 'orca plane status set VIC-301 Done']
  },
  {
    path: ['plane', 'comment', 'list'],
    summary: 'List comments on a Plane issue',
    usage: 'orca plane comment list <key-or-url> [--site <id>] [--json]',
    allowedFlags: [...SITE_FLAGS, 'issue'],
    positionalArgs: ['issue'],
    examples: ['orca plane comment list VIC-301 --json']
  },
  {
    path: ['plane', 'comment', 'add'],
    summary: 'Add a comment to a Plane issue',
    usage:
      'orca plane comment add <key-or-url> (--body <text> | --body-file <path|->) [--site <id>] [--json]',
    allowedFlags: [...SITE_FLAGS, 'issue', 'body', 'body-file'],
    positionalArgs: ['issue'],
    examples: ['orca plane comment add VIC-301 --body "Verified on staging"']
  }
]
