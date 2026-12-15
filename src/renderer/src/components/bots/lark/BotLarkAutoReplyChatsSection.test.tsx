// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import type { Bot, BotLarkApp } from '../../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { BotLarkAutoReplyChatsSection } from './BotLarkAutoReplyChatsSection'
import { BotLarkCard } from './BotLarkCard'

const listChatsMock = vi.fn()
const setAutoReplyChatsMock = vi.fn()
const refreshBotLarkMock = vi.fn()
let mockedBotLarkView: Record<string, unknown> = { status: 'loading' }

vi.mock('@/lib/bot-lark-calls', () => ({
  botLarkCalls: () => ({
    listChats: listChatsMock,
    setAutoReplyChats: setAutoReplyChatsMock,
    people: vi.fn().mockResolvedValue({ ok: true, value: { people: [] } })
  })
}))

vi.mock('@/lib/bot-lark-state', () => ({
  refreshBotLark: (...args: unknown[]) => refreshBotLarkMock(...args),
  useBotLark: () => mockedBotLarkView
}))

vi.mock('../use-bot-host-label', () => ({
  useBotHostLabel: () => null,
  useBotComputerLabel: () => 'Dev Host'
}))

describe('BotLarkAutoReplyChatsSection', () => {
  beforeEach(() => {
    listChatsMock.mockReset()
    setAutoReplyChatsMock.mockReset()
    refreshBotLarkMock.mockReset()
    mockedBotLarkView = { status: 'loading' }
    setAutoReplyChatsMock.mockImplementation(
      async (args: { appId: string; chatIds: string[] }) => ({
        ok: true,
        value: { appId: args.appId, autoReplyChatIds: [...args.chatIds] }
      })
    )
    refreshBotLarkMock.mockResolvedValue(undefined)
  })

  afterEach(() => {
    cleanup()
  })

  it('P1 #8: lists joined chats, applies authoritative setAutoReplyChats response immediately so rapid consecutive edits never overwrite the first edit', async () => {
    listChatsMock.mockResolvedValue({
      ok: true,
      value: {
        chats: [
          { chatId: 'oc_alerts', name: 'Production Alerts' },
          { chatId: 'oc_eng', name: 'Engineering' }
        ]
      }
    })

    const { rerender } = render(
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

    // Edit 1: Check Engineering to add oc_eng while parent prop is still ['oc_alerts'].
    const engCheckbox = screen.getByRole('checkbox', { name: /Engineering/ })
    fireEvent.click(engCheckbox)
    await waitFor(() =>
      expect(setAutoReplyChatsMock).toHaveBeenCalledWith({
        appId: 'cli_a1b2c3d4e5f60001',
        chatIds: ['oc_alerts', 'oc_eng']
      })
    )
    expect(refreshBotLarkMock).toHaveBeenCalledWith(LOCAL_EXECUTION_HOST_ID)

    // Edit 2 immediately BEFORE parent autoReplyChatIds prop refreshes: MUST preserve oc_eng!
    const input = screen.getByLabelText('Add group chat ID')
    fireEvent.change(input, { target: { value: ' oc_manual_99 ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() =>
      expect(setAutoReplyChatsMock).toHaveBeenLastCalledWith({
        appId: 'cli_a1b2c3d4e5f60001',
        chatIds: ['oc_alerts', 'oc_eng', 'oc_manual_99']
      })
    )

    // Once parent confirms the saved value, subsequent external refresh is accepted cleanly.
    rerender(
      <BotLarkAutoReplyChatsSection
        hostId={LOCAL_EXECUTION_HOST_ID}
        appId="cli_a1b2c3d4e5f60001"
        service="Feishu"
        autoReplyChatIds={['oc_alerts', 'oc_eng', 'oc_manual_99']}
        groupMsgStatus="active"
        canFetchChats
      />
    )
    expect(screen.getByText('oc_manual_99')).toBeTruthy()
  })

  it('R2 P1 #3: accepts cross-window uncheck reverting to an earlier value ([]) so checking B writes only [B]', async () => {
    listChatsMock.mockResolvedValue({
      ok: true,
      value: {
        chats: [
          { chatId: 'oc_a', name: 'Group A' },
          { chatId: 'oc_b', name: 'Group B' }
        ]
      }
    })

    const { rerender } = render(
      <BotLarkAutoReplyChatsSection
        hostId={LOCAL_EXECUTION_HOST_ID}
        appId="cli_a1b2c3d4e5f60001"
        service="Feishu"
        autoReplyChatIds={[]}
        groupMsgStatus="active"
        canFetchChats
      />
    )
    expect(await screen.findByText('Group A')).toBeTruthy()

    // 1) Window 1 checks Group A -> saves ['oc_a'], then parent confirms ['oc_a'].
    fireEvent.click(screen.getByRole('checkbox', { name: /Group A/ }))
    await waitFor(() =>
      expect(setAutoReplyChatsMock).toHaveBeenCalledWith({
        appId: 'cli_a1b2c3d4e5f60001',
        chatIds: ['oc_a']
      })
    )
    rerender(
      <BotLarkAutoReplyChatsSection
        hostId={LOCAL_EXECUTION_HOST_ID}
        appId="cli_a1b2c3d4e5f60001"
        service="Feishu"
        autoReplyChatIds={['oc_a']}
        groupMsgStatus="active"
        canFetchChats
      />
    )

    // 2) Another window unchecks Group A -> parent refreshes back to historical value [].
    rerender(
      <BotLarkAutoReplyChatsSection
        hostId={LOCAL_EXECUTION_HOST_ID}
        appId="cli_a1b2c3d4e5f60001"
        service="Feishu"
        autoReplyChatIds={[]}
        groupMsgStatus="active"
        canFetchChats
      />
    )
    expect(screen.getByRole('checkbox', { name: /Group A/ }).getAttribute('data-state')).toBe(
      'unchecked'
    )

    // 3) Window 1 now checks Group B -> MUST write only ['oc_b'], NOT resurrect ['oc_a', 'oc_b']!
    fireEvent.click(screen.getByRole('checkbox', { name: /Group B/ }))
    await waitFor(() =>
      expect(setAutoReplyChatsMock).toHaveBeenLastCalledWith({
        appId: 'cli_a1b2c3d4e5f60001',
        chatIds: ['oc_b']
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
    expect(screen.getByText('oc_saved_only')).toBeTruthy()

    fireEvent.click(screen.getByRole('checkbox', { name: /oc_saved_only/ }))
    await waitFor(() =>
      expect(setAutoReplyChatsMock).toHaveBeenCalledWith({
        appId: 'cli_a1b2c3d4e5f60001',
        chatIds: []
      })
    )
  })

  it('P1 #7: renders BotLarkCard cleanly without crashing when a legacy orcad omits autoReplyChatIds from bots.lark.state', () => {
    const app: BotLarkApp = {
      appId: 'cli_a1b2c3d4e5f60001',
      region: 'feishu',
      botName: 'Scout',
      tenantName: 'Northstar Labs',
      ownerOpenId: 'ou_owner_maya',
      ownerName: 'Maya Lin'
    }
    const bot: Bot = {
      id: 'bot-scout',
      name: 'Scout',
      hostId: LOCAL_EXECUTION_HOST_ID,
      folder: 'scout',
      folderWorkspaceId: 'ws-scout',
      agent: 'codex',
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [],
      slack: null,
      linear: null,
      github: null,
      larkApps: [app],
      chatSessionId: null,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000
    }
    // Simulate legacy remote orcad returning status without autoReplyChatIds.
    mockedBotLarkView = {
      status: 'ready',
      lark: {
        apps: [
          {
            appId: app.appId,
            region: 'feishu',
            botId: bot.id,
            botName: 'Scout',
            tenantName: 'Northstar Labs',
            ownerOpenId: 'ou_owner_maya',
            ownerName: 'Maya Lin',
            groupMsgStatus: 'active',
            wsState: 'connected'
          }
        ]
      }
    }

    render(
      <ConfirmationDialogProvider>
        <BotLarkCard bot={bot} app={app} defaultOpen />
      </ConfirmationDialogProvider>
    )

    expect(screen.getByText('How to ask')).toBeTruthy()
    expect(screen.getByText('Who can ask')).toBeTruthy()
    expect(screen.queryByText('Mention-free group chats')).toBeNull()
    expect(listChatsMock).not.toHaveBeenCalled()
  })
})
