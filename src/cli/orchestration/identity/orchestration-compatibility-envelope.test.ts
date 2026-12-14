import { describe, expect, it } from 'vitest'
import { OrchestrationRequestEvidence } from './orchestration-compatibility-envelope'

const CHAT = '55555555-5555-4555-8555-555555555555'

describe('the session a connector call names', () => {
  it('is sent with a bot chat’s reply, reaction and action, so the host can verify the chat', () => {
    const evidence = new OrchestrationRequestEvidence({
      ORCA_AGENT_SESSION_ID: CHAT,
      ORCA_AGENT_SESSION_CALLER_TOKEN: 'caller-tok-1',
      ORCA_AGENT_SESSION_SPAWN_TOKEN: 'spawn-tok-1'
    })
    for (const method of ['connector.act', 'connector.reply', 'connector.react']) {
      const local = evidence.envelopeFor(method, {
        remote: false,
        mutation: true,
        requestId: undefined
      }).orchestrationCompatibilityEvidence
      expect(local?.agentSessionId).toBe(CHAT)
      expect(local?.callerToken).toBe('caller-tok-1')
      expect(local?.spawnToken).toBe('spawn-tok-1')
      // A session id names a chat only on its own host.
      expect(
        evidence.envelopeFor(method, { remote: true, mutation: true, requestId: undefined })
          .orchestrationCompatibilityEvidence
      ).toBeUndefined()
    }
  })

  it('carries terminal-only worker identity for automations, webhooks, connectors, and Lark CLI RPCs', () => {
    const workerEnv = new OrchestrationRequestEvidence({
      ORCA_TERMINAL_HANDLE: 'term_worker_9',
      ORCA_PANE_KEY: 'pane_worker_9',
      ORCA_DISPATCH_ID: 'ctx_worker_9',
      ORCA_AGENT_LAUNCH_TOKEN: 'launch-secret-9',
      ORCA_BOT_TOOLS_TOKEN: 'bot-tok-9'
    })
    for (const method of [
      'automation.create',
      'automation.update',
      'webhooks.pause',
      'webhooks.delete',
      'bots.connectors',
      'bots.lark.cliSend',
      'bots.lark.cliRead'
    ]) {
      const local = workerEnv.envelopeFor(method, {
        remote: false,
        mutation: true,
        requestId: undefined
      }).orchestrationCompatibilityEvidence
      expect(local).toEqual(
        expect.objectContaining({
          terminalHandle: 'term_worker_9',
          paneKey: 'pane_worker_9',
          dispatchId: 'ctx_worker_9',
          launchToken: 'launch-secret-9',
          botToolsToken: 'bot-tok-9'
        })
      )
      expect(
        workerEnv.envelopeFor(method, { remote: true, mutation: true, requestId: undefined })
          .orchestrationCompatibilityEvidence
      ).toBeUndefined()
    }
  })
})
