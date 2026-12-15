// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { BotLarkAutoReplyChatsSection } from './BotLarkAutoReplyChatsSection'

const listChatsMock = vi.fn()
const setAutoReplyChatsMock = vi.fn()
const refreshBotLarkMock = vi.fn()

vi.mock('@/lib/bot-lark-calls', () => ({
  botLarkCalls: () => ({
    listChats: listChatsMock,
    setAutoReplyChats: setAutoReplyChatsMock
  })
}))

vi.mock('@/lib/bot-lark-state', () => ({
  refreshBotLark: (...args: unknown[]) => refreshBotLarkMock(...args)
}))

describe('BotLarkAutoReplyChatsSection', () => {
  beforeEach(() => {
    listChatsMock.mockReset()
    setAutoReplyChatsMock.mockReset()
    refreshBotLarkMock.mockReset()
    setAutoReplyChatsMock.mockResolvedValue({
      ok: true,
      value: { appId: 'cli_a1b2c3d4e5f60001', autoReplyChatIds: [] }
    })
    refreshBotLarkMock.mockResolvedValue(undefined)
  })

  afterEach(() => {
    cleanup()
  })

  it('lists joined chats, toggles selection via bots.lark.setAutoReplyChats, and supports manual chatId entry', async () => {
    listChatsMock.mockResolvedValue({
      ok: true,
      value: {
        chats: [
          { chatId: 'oc_alerts', name: 'Production Alerts' },
          { chatId: 'oc_eng', name: 'Engineering' }
        ]
      }
    })

    render(
      <BotLarkAutoReplyChatsSection
        hostId={LOCAL_EXECUTION_HOST_ID}
        appId="cli_a1b2c3d4e5f60001"
        service="Feishu"
        autoReplyChatIds={['oc_alerts']}
        groupMsgStatus="active"
        canFetchChats
      />
    )

    expect(await screen.findByText('Production Alerts')).toBeTruthy()
    expect(screen.getByText('Engineering')).toBeTruthy()
    expect(screen.queryByText(/im:message\.group_msg/)).toBeNull()

    // Check Engineering to add oc_eng.
    const engCheckbox = screen.getByRole('checkbox', { name: /Engineering/ })
    fireEvent.click(engCheckbox)
    await waitFor(() =>
      expect(setAutoReplyChatsMock).toHaveBeenCalledWith({
        appId: 'cli_a1b2c3d4e5f60001',
        chatIds: ['oc_alerts', 'oc_eng']
      })
    )
    expect(refreshBotLarkMock).toHaveBeenCalledWith(LOCAL_EXECUTION_HOST_ID)

    // Add manual oc_... chatId.
    const input = screen.getByLabelText('Add group chat ID')
    fireEvent.change(input, { target: { value: ' oc_manual_99 ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() =>
      expect(setAutoReplyChatsMock).toHaveBeenLastCalledWith({
        appId: 'cli_a1b2c3d4e5f60001',
        chatIds: ['oc_alerts', 'oc_manual_99']
      })
    )
  })

  it('shows group_msg permission hint when missing and falls back to manual chatId input when listChats fails', async () => {
    listChatsMock.mockResolvedValue({ ok: false, error: 'network_error' })

    render(
      <BotLarkAutoReplyChatsSection
        hostId={LOCAL_EXECUTION_HOST_ID}
        appId="cli_a1b2c3d4e5f60001"
        service="Feishu"
        autoReplyChatIds={['oc_saved_only']}
        groupMsgStatus="missing"
        canFetchChats
      />
    )

    expect(await screen.findByText(/Could not load joined groups/)).toBeTruthy()
    expect(screen.getByText(/im:message\.group_msg/)).toBeTruthy()
    // Previously configured chatId still renders so user can uncheck it.
    expect(screen.getByText('oc_saved_only')).toBeTruthy()

    fireEvent.click(screen.getByRole('checkbox', { name: /oc_saved_only/ }))
    await waitFor(() =>
      expect(setAutoReplyChatsMock).toHaveBeenCalledWith({
        appId: 'cli_a1b2c3d4e5f60001',
        chatIds: []
      })
    )
  })
})
