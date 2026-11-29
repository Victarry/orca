// `--on "plane.issue_created in=VIC,ARD contains=..."`: local polling rules for self-hosted Plane.
import { createHash } from 'node:crypto'
import {
  PLANE_EVENT_KINDS,
  type AutomationPlaneTrigger,
  type PlaneEventKind
} from '../../shared/automation-plane-triggers'
import { RuntimeClientError } from '../runtime/connection/types'

type Entry = readonly [key: string, value: string, ...written: string[]]

const PLANE_FILTER_KEYS = ['in', 'subject', 'contains', 'site'] as const
type PlaneFilterKey = (typeof PLANE_FILTER_KEYS)[number]

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

export function isPlaneEventHead(head: string): head is `plane.${PlaneEventKind}` {
  return PLANE_EVENT_KINDS.some((event) => `plane.${event}` === head)
}

function ruleId(rule: Omit<AutomationPlaneTrigger, 'id'>): string {
  return `on-${createHash('sha256').update(JSON.stringify(rule)).digest('hex').slice(0, 16)}`
}

export function parsePlaneTrigger(
  spec: string,
  head: `plane.${PlaneEventKind}`,
  entries: readonly Entry[]
): AutomationPlaneTrigger {
  const values = new Map<PlaneFilterKey, string>()
  for (const [key, value] of entries) {
    const known = PLANE_FILTER_KEYS.find((entry) => entry === key)
    if (!known) {
      throw invalid(
        `Unknown filter "${key}=" in --on "${spec}". Use in=, subject=, contains= or site=.`
      )
    }
    if (values.has(known) || !value.trim()) {
      throw invalid(`--on "${spec}" needs one value for ${known}=.`)
    }
    values.set(known, value.trim())
  }
  const projects = values
    .get('in')
    ?.split(',')
    .map((entry) => entry.trim().toUpperCase())
    .filter(Boolean)
  if (values.has('in') && (!projects || projects.length === 0)) {
    throw invalid(`--on "${spec}" needs in= to list Plane project keys, separated by commas.`)
  }
  const eventName = head.slice('plane.'.length)
  const event = PLANE_EVENT_KINDS.find((entry) => entry === eventName)
  if (!event) {
    throw invalid(`Unknown Plane event "${head}".`)
  }
  const siteId = values.get('site')
  const subject = values.get('subject')?.toUpperCase()
  const textContains = values.get('contains')
  const rule: Omit<AutomationPlaneTrigger, 'id'> = {
    source: 'plane',
    event,
    ...(siteId ? { siteId } : {}),
    ...(projects?.length ? { in: [...new Set(projects)].sort() } : {}),
    ...(subject ? { subject } : {}),
    ...(textContains ? { textContains } : {})
  }
  return { id: ruleId(rule), ...rule }
}

function quoted(value: string): string {
  return /[\s"\\]/.test(value) ? `"${value.replace(/["\\]/g, '\\$&')}"` : value
}

export function formatPlaneTrigger(trigger: AutomationPlaneTrigger): string {
  return [
    `plane.${trigger.event}`,
    ...(trigger.in?.length ? [`in=${trigger.in.join(',')}`] : []),
    ...(trigger.subject ? [`subject=${quoted(trigger.subject)}`] : []),
    ...(trigger.textContains ? [`contains=${quoted(trigger.textContains)}`] : []),
    ...(trigger.siteId ? [`site=${quoted(trigger.siteId)}`] : [])
  ].join(' ')
}

const PLANE_EVENT_WORDS: Record<PlaneEventKind, string> = {
  issue_created: 'a Plane issue is created',
  assigned: 'a Plane issue is assigned',
  issue_moved: 'a Plane issue changes state',
  comment: 'a comment is posted on a Plane issue'
}

export function describePlaneTrigger(trigger: AutomationPlaneTrigger): string {
  return [
    PLANE_EVENT_WORDS[trigger.event],
    ...(trigger.in?.length ? [`in ${trigger.in.join(', ')}`] : []),
    ...(trigger.subject ? [`on ${trigger.subject}`] : []),
    ...(trigger.textContains ? [`containing "${trigger.textContains}"`] : []),
    ...(trigger.siteId ? [`on site ${trigger.siteId}`] : [])
  ].join(', ')
}

export const PLANE_TRIGGER_OPTIONS = [
  'plane:',
  '  plane.issue_created  when a new Plane issue is created',
  '  plane.assigned  when a Plane issue is assigned',
  '  plane.issue_moved  when a Plane issue moves to another state',
  '  plane.comment  when a comment is added to a Plane issue',
  '  in=<project keys>  only in these Plane projects (e.g. VIC,ARD), comma-separated',
  '  subject=<issue key>  only this Plane issue (e.g. VIC-301)',
  '  contains="<text>"  only when title, description, or comment contains this (any case)',
  '  site=<site id>  only this connected Plane site; all connected sites by default',
  '  Polled locally about once a minute on this computer (never sent to Orca Cloud). Results can post directly to a Plane issue with --results-to plane:<ISSUE_KEY>.'
].join('\n')
