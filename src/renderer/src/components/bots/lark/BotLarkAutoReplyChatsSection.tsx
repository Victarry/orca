// Settings section to toggle mention-free auto-reply group chats for a Feishu/Lark app.
import React, { useEffect, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { botLarkCalls } from '@/lib/bot-lark-calls'
import { refreshBotLark } from '@/lib/bot-lark-state'
import type {
  ConnectorLarkChatSummary,
  LarkGroupMsgStatus
} from '../../../../../shared/connector-bot-lark-contract'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { BotConnectorSection } from '../bot-connector-people'
import { botErrorMessage } from '../bot-presentation'

function dedupeChatIds(ids: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of ids) {
    const trimmed = raw.trim()
    if (!trimmed || seen.has(trimmed)) {
      continue
    }
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

async function runWithSavingFlag(
  setSaving: (saving: boolean) => void,
  work: () => Promise<boolean>
): Promise<boolean> {
  setSaving(true)
  try {
    return await work()
  } finally {
    setSaving(false)
  }
}

export function BotLarkAutoReplyChatsSection({
  hostId,
  appId,
  service,
  autoReplyChatIds,
  groupMsgStatus,
  canFetchChats
}: {
  hostId: ExecutionHostId
  appId: string
  service: string
  autoReplyChatIds?: readonly string[]
  groupMsgStatus?: LarkGroupMsgStatus
  canFetchChats: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [chats, setChats] = useState<ConnectorLarkChatSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [manualChatId, setManualChatId] = useState('')
  const [reloadToken, setReloadToken] = useState(0)
  const [savedOverride, setSavedOverride] = useState<{
    scopeKey: string
    ids: string[]
    savedKey: string
    supersededKeys: readonly string[]
  } | null>(null)

  const scopeKey = `${hostId}\0${appId}`
  const propChatIds = Array.isArray(autoReplyChatIds) ? dedupeChatIds(autoReplyChatIds) : []
  const propKey = propChatIds.join('\0')
  const useOverride =
    savedOverride !== null &&
    savedOverride.scopeKey === scopeKey &&
    (propKey === savedOverride.savedKey || savedOverride.supersededKeys.includes(propKey))
  const currentChatIds = useOverride ? savedOverride.ids : propChatIds

  useEffect(() => {
    if (!canFetchChats) {
      return
    }
    let cancelled = false
    setLoading(true)
    setLoadFailed(false)
    void botLarkCalls(hostId)
      .listChats({ appId })
      .then((res) => {
        if (cancelled) {
          return
        }
        if (res.ok) {
          setChats(res.value.chats)
        } else {
          setLoadFailed(true)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadFailed(true)
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [hostId, appId, canFetchChats, reloadToken])

  const selectedSet = new Set(currentChatIds)
  const knownIds = new Set(chats.map((chat) => chat.chatId))
  const rows: ConnectorLarkChatSummary[] = [
    ...chats,
    ...currentChatIds
      .filter((chatId) => !knownIds.has(chatId))
      .map((chatId) => ({ chatId, name: chatId }))
  ]

  const persist = (nextChatIds: readonly string[]): Promise<boolean> => {
    const normalized = dedupeChatIds(nextChatIds)
    const priorKey = currentChatIds.join('\0')
    return runWithSavingFlag(setSaving, async () => {
      try {
        const res = await botLarkCalls(hostId).setAutoReplyChats({ appId, chatIds: normalized })
        if (!res.ok) {
          toast.error(
            t(
              'bots.lark.autoReply.saveFailed',
              'Could not save mention-free group chats. Try again.'
            )
          )
          return false
        }
        const authoritative = dedupeChatIds(res.value.autoReplyChatIds)
        const savedKey = authoritative.join('\0')
        setSavedOverride((prev) => {
          const priorKeys =
            prev && prev.scopeKey === scopeKey
              ? [...prev.supersededKeys, prev.savedKey, propKey, priorKey]
              : [propKey, priorKey]
          return {
            scopeKey,
            ids: authoritative,
            savedKey,
            supersededKeys: [...new Set(priorKeys)].filter((key) => key !== savedKey)
          }
        })
        void refreshBotLark(hostId)
        return true
      } catch (error: unknown) {
        toast.error(botErrorMessage(error))
        return false
      }
    })
  }

  const toggleChat = (chatId: string, checked: boolean): void => {
    const next = checked
      ? [...currentChatIds, chatId]
      : currentChatIds.filter((id) => id !== chatId)
    void persist(next)
  }

  const handleAddManual = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const trimmed = manualChatId.trim()
    if (!trimmed || saving) {
      return
    }
    if (selectedSet.has(trimmed)) {
      setManualChatId('')
      return
    }
    void persist([...currentChatIds, trimmed]).then((ok) => {
      if (ok) {
        setManualChatId('')
      }
    })
  }

  const needsGroupMsgScope = groupMsgStatus !== 'active'

  return (
    <BotConnectorSection
      title={t('bots.lark.autoReply.heading', 'Mention-free group chats')}
      count={currentChatIds.length > 0 ? currentChatIds.length : undefined}
      action={
        canFetchChats ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={loading}
            aria-label={t('bots.lark.autoReply.refresh', 'Refresh groups')}
            onClick={() => setReloadToken((n) => n + 1)}
          >
            {loading ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <RefreshCw className="size-3" />
            )}
          </Button>
        ) : undefined
      }
    >
      <div className="space-y-2.5 text-xs">
        <p className="leading-5 text-muted-foreground">
          {t(
            'bots.lark.autoReply.description',
            'Authorized people posting in selected groups start a dedicated side chat immediately without @mentioning the bot.'
          )}
        </p>
        {needsGroupMsgScope ? (
          <p className="rounded-md border border-border bg-muted/40 px-2.5 py-1.5 leading-5 text-muted-foreground">
            {t(
              'bots.lark.autoReply.permissionHint',
              'Requires the im:message.group_msg permission in {{service}} so the bot can receive unmentioned group messages.',
              { service }
            )}
          </p>
        ) : null}
        {loadFailed ? (
          <p className="text-muted-foreground">
            {t(
              'bots.lark.autoReply.loadFailed',
              'Could not load joined groups. You can still add a group chat ID (oc_…) below.'
            )}
          </p>
        ) : null}
        {rows.length > 0 ? (
          <div className="scrollbar-sleek max-h-44 space-y-1 overflow-y-auto pr-1">
            {rows.map((chat) => {
              const checked = selectedSet.has(chat.chatId)
              const checkboxId = `lark-autoreply-${appId}-${chat.chatId}`
              return (
                <label
                  key={chat.chatId}
                  htmlFor={checkboxId}
                  className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-accent/50"
                >
                  <Checkbox
                    id={checkboxId}
                    checked={checked}
                    disabled={saving}
                    onCheckedChange={(value) => toggleChat(chat.chatId, value === true)}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-foreground">{chat.name}</span>
                    {chat.name !== chat.chatId ? (
                      <span className="block truncate font-mono text-2xs text-muted-foreground">
                        {chat.chatId}
                      </span>
                    ) : null}
                  </span>
                </label>
              )
            })}
          </div>
        ) : !loading && !loadFailed ? (
          <p className="text-muted-foreground">
            {t(
              'bots.lark.autoReply.empty',
              'No joined groups found yet. Add the bot to a group or enter a chat ID below.'
            )}
          </p>
        ) : null}
        <form className="flex items-center gap-1.5" onSubmit={handleAddManual}>
          <Input
            variant="code"
            value={manualChatId}
            onChange={(event) => setManualChatId(event.target.value)}
            placeholder={t('bots.lark.autoReply.manualPlaceholder', 'oc_…')}
            aria-label={t('bots.lark.autoReply.manualLabel', 'Add group chat ID')}
            className="h-7 flex-1"
            disabled={saving}
          />
          <Button
            type="submit"
            size="xs"
            variant="outline"
            disabled={saving || manualChatId.trim().length === 0}
          >
            {t('bots.lark.autoReply.add', 'Add')}
          </Button>
        </form>
      </div>
    </BotConnectorSection>
  )
}
