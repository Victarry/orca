import type { AutomationBotResultsTo } from '../automation-bot-target'
import { GOOGLE_EVENT_SOURCES } from '../automation-google-triggers'
import { PLANE_EVENT_SOURCES } from '../automation-plane-triggers'

/** Where a copy's results go, by kind only: the channel or issue is the recipient's to pick. */
export const BOT_PACKAGE_RESULTS = [
  'chat',
  'slack-channel',
  'linear-issue',
  'plane-issue',
  'lark-chat',
  'none'
] as const
export const BOT_PACKAGE_EVENT_RESULTS = [...BOT_PACKAGE_RESULTS, 'thread'] as const
export const BOT_PACKAGE_CONNECTORS = [
  'github',
  'slack',
  'linear',
  'google',
  'plane',
  'composio'
] as const
export const BOT_PACKAGE_EVENT_SOURCES = [
  'slack',
  'github',
  'linear',
  ...GOOGLE_EVENT_SOURCES,
  ...PLANE_EVENT_SOURCES
] as const

/** A results place, by kind. */
export function botPackageResults(
  resultsTo: AutomationBotResultsTo
): (typeof BOT_PACKAGE_EVENT_RESULTS)[number] {
  if (typeof resultsTo === 'string') {
    return resultsTo
  }
  return 'channel' in resultsTo
    ? 'slack-channel'
    : 'planeIssue' in resultsTo
      ? 'plane-issue'
      : 'lark' in resultsTo
        ? 'lark-chat'
        : 'linear-issue'
}
