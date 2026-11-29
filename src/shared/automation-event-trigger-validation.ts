import { assertAutomationOnce } from './automation-once'
import type { Automation } from './automations/automation-definition'
import { hookIdOfRule } from './connector-webhook-contract'
import { isGoogleTrigger } from './automation-google-triggers'
import { isPlaneTrigger } from './automation-plane-triggers'
import {
  hasAutomationSchedule,
  isWebhookTrigger,
  type AutomationEventTrigger,
  type AutomationWebhookTrigger
} from './automation-event-triggers'

// What works instead: a wait made in a thread's chat answers there with no flags.
const CALLER_THREAD_WAIT =
  'For a reminder or wait made while replying in a thread, leave out --runs-in and --results-to (and --agent, --model and --effort): it answers in that thread.'

// A thread is only an event's: a schedule, a webhook call or the bot's Chat has none to answer in.
export function assertThreadResults(automation: Automation): void {
  const triggers = automation.on ?? []
  const refuse = (why: string) => new Error(automation.once ? `${why} ${CALLER_THREAD_WAIT}` : why)
  if (hasAutomationSchedule(automation) || triggers.length === 0) {
    throw refuse(
      "--results-to thread answers in each event's thread, so only events can start the automation."
    )
  }
  if (triggers.some(isWebhookTrigger)) {
    throw refuse('A webhook call has no thread; send its results somewhere else.')
  }
  if (triggers.some((trigger) => isGoogleTrigger(trigger))) {
    throw refuse('A Gmail or Calendar event has no thread; send its results somewhere else.')
  }
  if (triggers.some((trigger) => isPlaneTrigger(trigger))) {
    throw refuse(
      'A Plane event has no Orca Cloud thread; send results to chat or --results-to plane:<ISSUE_KEY>.'
    )
  }
  if (automation.bot?.runsIn !== 'new') {
    throw refuse(
      "A run that answers in the event's thread needs its own conversation (--runs-in new)."
    )
  }
}

export function assertWebhookTrigger(
  trigger: AutomationWebhookTrigger,
  triggers: readonly AutomationEventTrigger[]
): void {
  if (triggers.filter(isWebhookTrigger).length > 1) {
    throw new Error('An automation can have only one webhook.')
  }
  if (hookIdOfRule(trigger.id) === null || !Number.isInteger(trigger.rev) || trigger.rev < 1) {
    throw new Error('This webhook has not been made yet.')
  }
}

export function assertOnceStarts(automation: Automation): void {
  if (!automation.bot) {
    throw new Error('Only bot automations can run once.')
  }
  if (hasAutomationSchedule(automation)) {
    throw new Error('A run-once automation starts on an event or at its --by time, not a schedule.')
  }
  if (!automation.on?.length && automation.once?.by === undefined) {
    throw new Error('A run-once automation needs an event (--on) or a time (--by).')
  }
  assertAutomationOnce(automation)
}
