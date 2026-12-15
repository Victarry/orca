import { describe, expect, it, vi } from 'vitest'
import {
  expandLarkMergeForward,
  fetchLarkTopicRootContext,
  MAX_LARK_MERGE_FORWARD_CHARS,
  MAX_LARK_ROOT_CONTEXT_CHARS
} from './lark-inbound-context'
import type { LarkListedMessage } from './lark-rest-client'

describe('lark-inbound-context', () => {
  it('expands merge_forward items in chronological order, skipping outer self and formatting text, post, card, and media', async () => {
    const items: LarkListedMessage[] = [
      {
        messageId: 'om_mf_outer',
        msgType: 'merge_forward',
        createTime: '1700000001000',
        senderId: 'ou_sender',
        senderType: 'user',
        bodyContent: 'Merged and Forwarded Message'
      },
      {
        messageId: 'om_child_2',
        upperMessageId: 'om_mf_outer',
        msgType: 'interactive',
        createTime: '1700000000200',
        senderId: 'cli_ci',
        senderType: 'app',
        bodyContent: JSON.stringify({
          title: 'Build Failed',
          elements: [[{ tag: 'text', text: 'exit code 1' }]]
        })
      },
      {
        messageId: 'om_child_1',
        upperMessageId: 'om_mf_outer',
        msgType: 'text',
        createTime: '1700000000100',
        senderId: 'ou_alice',
        senderType: 'user',
        bodyContent: JSON.stringify({ text: 'deploy started' })
      },
      {
        messageId: 'om_child_3',
        upperMessageId: 'om_mf_outer',
        msgType: 'file',
        createTime: '1700000000300',
        senderId: 'ou_bob',
        senderType: 'user',
        bodyContent: JSON.stringify({ file_key: 'f_1', file_name: 'crash.log' })
      }
    ]
    const getMessageItems = vi.fn(async () => items)
    const text = await expandLarkMergeForward({ getMessageItems }, 'om_mf_outer')

    expect(getMessageItems).toHaveBeenCalledWith('om_mf_outer')
    expect(text).toContain('[Merged and forwarded messages]')
    const idx1 = text.indexOf('- ou_alice: deploy started')
    const idx2 = text.indexOf('- cli_ci (app):')
    const idx3 = text.indexOf('- ou_bob: [file: crash.log]')
    expect(idx1).toBeGreaterThan(-1)
    expect(idx2).toBeGreaterThan(idx1)
    expect(idx3).toBeGreaterThan(idx2)
    expect(text).toContain('Build Failed')
    expect(text).toContain('exit code 1')
    expect(text).not.toContain('Merged and Forwarded Message')
  })

  it('enforces max 50 items, nesting depth 2, 24 KiB text cap, and degrades gracefully on REST failure', async () => {
    const manyItems: LarkListedMessage[] = [
      {
        messageId: 'om_mf_many',
        msgType: 'merge_forward',
        bodyContent: 'Merged and Forwarded Message'
      },
      ...Array.from({ length: 55 }, (_, i) => ({
        messageId: `om_m_${i}`,
        upperMessageId: 'om_mf_many',
        msgType: 'text',
        createTime: String(1_000 + i),
        senderId: 'ou_u',
        senderType: 'user',
        bodyContent: JSON.stringify({ text: `line ${i}` })
      }))
    ]
    const manyText = await expandLarkMergeForward(
      { getMessageItems: async () => manyItems },
      'om_mf_many'
    )
    expect(manyText).toContain('line 0')
    expect(manyText).toContain('line 49')
    expect(manyText).not.toContain('line 50')
    expect(manyText).toContain('5 more forwarded message(s) omitted')

    // Nesting depth cap: outer (0) -> nested1 (1, expanded) -> nested2 (2, stopped at limit).
    const nestedItems: LarkListedMessage[] = [
      { messageId: 'om_outer', msgType: 'merge_forward' },
      {
        messageId: 'om_nested_1',
        upperMessageId: 'om_outer',
        msgType: 'merge_forward',
        senderId: 'ou_a',
        senderType: 'user'
      },
      {
        messageId: 'om_nested_leaf',
        upperMessageId: 'om_nested_1',
        msgType: 'text',
        senderId: 'ou_b',
        senderType: 'user',
        bodyContent: JSON.stringify({ text: 'inside level 1' })
      },
      {
        messageId: 'om_nested_2',
        upperMessageId: 'om_nested_1',
        msgType: 'merge_forward',
        senderId: 'ou_c',
        senderType: 'user'
      },
      {
        messageId: 'om_too_deep',
        upperMessageId: 'om_nested_2',
        msgType: 'text',
        senderId: 'ou_d',
        senderType: 'user',
        bodyContent: JSON.stringify({ text: 'should not appear' })
      }
    ]
    const nestedText = await expandLarkMergeForward(
      { getMessageItems: async () => nestedItems },
      'om_outer'
    )
    expect(nestedText).toContain('inside level 1')
    expect(nestedText).toContain('nesting limit reached')
    expect(nestedText).not.toContain('should not appear')

    // 24 KiB cap.
    const hugeItems: LarkListedMessage[] = [
      { messageId: 'om_huge', msgType: 'merge_forward' },
      {
        messageId: 'om_huge_child',
        upperMessageId: 'om_huge',
        msgType: 'text',
        senderId: 'ou_u',
        senderType: 'user',
        bodyContent: JSON.stringify({ text: 'z'.repeat(30_000) })
      }
    ]
    const hugeText = await expandLarkMergeForward(
      { getMessageItems: async () => hugeItems },
      'om_huge'
    )
    expect(hugeText.length).toBeLessThanOrEqual(MAX_LARK_MERGE_FORWARD_CHARS)
    expect(hugeText).toContain('... [truncated]')

    // REST failure degrades without throwing.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const degraded = await expandLarkMergeForward(
        {
          getMessageItems: async () => {
            throw new Error('HTTP 403')
          }
        },
        'om_fail'
      )
      expect(degraded).toBe('[Merged and forwarded messages (could not fetch details)]')
    } finally {
      warn.mockRestore()
    }
  })

  it('fetches and caps topic root message context (including merge_forward roots) and returns null on failure', async () => {
    const longCard: LarkListedMessage[] = [
      {
        messageId: 'om_root_card',
        msgType: 'interactive',
        bodyContent: JSON.stringify({
          title: 'Long Alert',
          elements: [[{ tag: 'text', text: 'a'.repeat(20_000) }]]
        })
      }
    ]
    const rootText = await fetchLarkTopicRootContext(
      { getMessageItems: async () => longCard },
      'om_root_card'
    )
    expect(rootText).not.toBeNull()
    expect(rootText?.startsWith('[Topic root message]\nLong Alert')).toBe(true)
    expect(rootText!.length).toBeLessThanOrEqual(MAX_LARK_ROOT_CONTEXT_CHARS + 32)
    expect(rootText).toContain('... [truncated]')

    const mfRoot: LarkListedMessage[] = [
      {
        messageId: 'om_root_mf',
        msgType: 'merge_forward',
        bodyContent: 'Merged and Forwarded Message'
      },
      {
        messageId: 'om_root_mf_1',
        upperMessageId: 'om_root_mf',
        msgType: 'text',
        senderId: 'ou_ops',
        senderType: 'user',
        bodyContent: JSON.stringify({ text: 'DB failover triggered' })
      }
    ]
    const mfRootText = await fetchLarkTopicRootContext(
      { getMessageItems: async () => mfRoot },
      'om_root_mf'
    )
    expect(mfRootText).toContain('[Topic root message]')
    expect(mfRootText).toContain('DB failover triggered')

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(
        await fetchLarkTopicRootContext(
          {
            getMessageItems: async () => {
              throw new Error('network_down')
            }
          },
          'om_root_err'
        )
      ).toBeNull()
    } finally {
      warn.mockRestore()
    }
  })
})
