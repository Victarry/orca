import { useState } from 'react'
import { PlaneIcon } from '@/components/icons/PlaneIcon'
import { PlaneConnectDialog } from '@/components/integrations/task-trackers/plane-connect-dialog'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { Bot } from '../../../../shared/bot-types'
import { NativeChatCardFrame, NativeChatCardStatus } from './NativeChatCardFrame'
import { NativeChatOfferActions, useNativeChatOffer } from './NativeChatOfferActions'

export function NativeChatPlaneOfferCard({
  bot,
  messageId
}: {
  bot: Bot
  messageId: string
}): React.JSX.Element {
  const t = useTranslate()
  const planeStatus = useAppStore((s) => s.planeStatus)
  const answering = useNativeChatOffer(bot.id, messageId)
  const [connectOpen, setConnectOpen] = useState(false)

  const connected = planeStatus.connected && bot.plane !== false
  const sites = planeStatus.sites ?? []

  return (
    <>
      <NativeChatCardFrame
        avatar={
          <span className="mt-0.5 flex size-7 items-center justify-center rounded-md border border-border/50 bg-muted/50">
            <PlaneIcon className="size-4 text-foreground" />
          </span>
        }
        heading={t('components.native-chat.connectorOffer.heading', 'Connect a service')}
        status={
          connected ? (
            <NativeChatCardStatus tone="success">
              {t('components.native-chat.connectorOffer.connected', 'Connected')}
            </NativeChatCardStatus>
          ) : null
        }
        title={t('plane.providerLabel', 'Plane')}
        footer={
          connected ? undefined : (
            <NativeChatOfferActions offer={answering}>
              <Button type="button" size="sm" onClick={() => setConnectOpen(true)}>
                {t('plane.taskPage.connectButton', 'Connect Plane')}
              </Button>
            </NativeChatOfferActions>
          )
        }
      >
        {connected ? (
          <p className="text-xs text-muted-foreground">
            {sites.map((site) => `${site.displayName} (${site.workspaceSlug})`).join(', ')}
          </p>
        ) : (
          <p className="mt-0.5">
            {t(
              'plane.offerCard.description',
              'Connect your self-hosted Plane instance directly on this computer. Works without Orca Cloud.'
            )}
          </p>
        )}
      </NativeChatCardFrame>
      <PlaneConnectDialog open={connectOpen} onOpenChange={setConnectOpen} />
    </>
  )
}
