import { useState } from 'react'
import { AlertCircle, CheckCircle2, LoaderCircle, Unlink } from 'lucide-react'
import { PlaneIcon } from '@/components/icons/PlaneIcon'
import { PlaneConnectDialog } from '@/components/integrations/task-trackers/plane-connect-dialog'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { taskProviderErrorMessage } from '@/lib/work-items/task-provider-error-copy'
import {
  getProviderRuntimeContextKey,
  hasRemoteProviderRuntime,
  useProviderRuntimeSessionGeneration
} from '@/runtime/hosts/observations/provider-runtime-context'
import { recomputeOn } from '@/lib/recompute-on'
import { useAppStore } from '@/store/index'
import { getProviderAccountScope } from '../../provider-accounts/provider-account-scope'
import { ProviderHostScopeControl } from '../../provider-accounts/ProviderHostScopeControl'
import { UnsealedCredentialNotice } from '../../provider-accounts/UnsealedCredentialNotice'
import { useIntegrationSubordinateRowClass } from '../presentation/integration-card-presentation'
import {
  IntegrationCardDetails,
  IntegrationCardShell
} from '../presentation/integration-card-shell'
import { PLANE_INTEGRATION_SECTION_ID } from './task-provider-integration-section-ids'

type VerificationResult = { state: 'ok' | 'error'; error?: string }

export function PlaneIntegrationCard(): React.JSX.Element {
  const t = useTranslate()
  const planeStatus = useAppStore((s) => s.planeStatus)
  const planeStatusChecked = useAppStore((s) => s.planeStatusChecked)
  const planeStatusContextKey = useAppStore((s) => s.planeStatusContextKey)
  const checkPlaneConnection = useAppStore((s) => s.checkPlaneConnection)
  const disconnectPlane = useAppStore((s) => s.disconnectPlane)
  const testPlaneConnection = useAppStore((s) => s.testPlaneConnection)
  const settings = useAppStore((s) => s.settings)
  const mountedRef = useMountedRef()

  const [dialogOpen, setDialogOpen] = useState(false)
  const [testingSiteId, setTestingSiteId] = useState<string | null>(null)
  const [testResultBySite, setTestResultBySite] = useState<Record<string, VerificationResult>>({})

  const providerRuntimeSessionGeneration = useProviderRuntimeSessionGeneration()
  const providerRuntimeContextKey = recomputeOn([providerRuntimeSessionGeneration], () =>
    getProviderRuntimeContextKey(settings)
  )
  const contextMatches = planeStatusContextKey === providerRuntimeContextKey
  const checking = !contextMatches || !planeStatusChecked
  const connected = contextMatches && planeStatus.connected
  const sites = planeStatus.sites ?? []
  const siteCount = sites.length || (connected ? 1 : 0)
  const accountScope = getProviderAccountScope(settings, t)
  const credentialCopy = hasRemoteProviderRuntime(settings)
    ? t(
        'plane.integrationCard.remoteCredentialCopy',
        'Connect a self-hosted Plane instance with a Personal API key. Credentials are stored encrypted on the selected remote runtime.'
      )
    : t(
        'plane.integrationCard.localCredentialCopy',
        'Connect a self-hosted Plane instance over HTTP or HTTPS with a Personal API key. Credentials stay local and encrypted on this computer.'
      )
  const subordinateRowClass = useIntegrationSubordinateRowClass('flex items-center gap-3')
  const accountScopeRowClass = useIntegrationSubordinateRowClass('text-xs')

  const handleDisconnect = async (siteId?: string): Promise<void> => {
    await disconnectPlane(siteId)
    if (mountedRef.current) {
      setTestResultBySite({})
    }
  }

  const handleTest = async (siteId: string): Promise<void> => {
    setTestingSiteId(siteId)
    setTestResultBySite((prev) => {
      const next = { ...prev }
      delete next[siteId]
      return next
    })
    const result = await testPlaneConnection(siteId)
    if (!mountedRef.current) {
      return
    }
    setTestResultBySite((prev) => ({
      ...prev,
      [siteId]: result.ok
        ? { state: 'ok' }
        : { state: 'error', error: taskProviderErrorMessage(result) }
    }))
    setTestingSiteId(null)
  }

  return (
    <IntegrationCardShell
      settingsSectionId={PLANE_INTEGRATION_SECTION_ID}
      icon={<PlaneIcon className="size-5" />}
      name="Plane"
      description={
        connected
          ? t(
              siteCount === 1
                ? 'auto.components.settings.task.tracker.integration.cards.connectedSiteSingular'
                : 'auto.components.settings.task.tracker.integration.cards.connectedSitePlural',
              siteCount === 1 ? '{{count}} site connected' : '{{count}} sites connected',
              { count: siteCount }
            )
          : checking
            ? t('plane.integrationCard.checking', 'Checking Plane access before showing actions.')
            : t(
                'plane.integrationCard.description',
                'Browse, update, and start workspaces from self-hosted Plane issues.'
              )
      }
      checking={checking}
      statusTone={connected ? 'connected' : 'attention'}
      statusLabel={
        connected
          ? t('auto.components.settings.jira.integration.card.statusConnected', 'Connected')
          : t('auto.components.settings.jira.integration.card.statusNotConnected', 'Not connected')
      }
      actions={
        !checking ? (
          <Button
            variant={connected ? 'outline' : 'default'}
            size="sm"
            onClick={() => setDialogOpen(true)}
          >
            {connected
              ? t('plane.integrationCard.addSite', 'Add Plane site')
              : t('plane.integrationCard.connect', 'Connect Plane')}
          </Button>
        ) : null
      }
    >
      <IntegrationCardDetails>
        <UnsealedCredentialNotice
          protection={planeStatus.credentialProtection ?? null}
          credentialName={t('plane.integrationCard.apiKeyName', 'Your Plane API key')}
        />
        <ProviderHostScopeControl
          labelPrefix={t(
            'auto.components.settings.task.tracker.integration.cards.account_scope_prefix',
            'Account scope'
          )}
          scope={accountScope}
          className={accountScopeRowClass}
        />
        {connected && sites.length > 0 ? (
          <div className="space-y-2">
            {sites.map((site) => {
              const testResult = testResultBySite[site.id]
              const testing = testingSiteId === site.id
              return (
                <div key={site.id} className={subordinateRowClass}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-foreground">
                      {site.displayName}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {site.baseUrl}/{site.workspaceSlug}
                      {site.viewerDisplayName ? ` · ${site.viewerDisplayName}` : ''}
                    </p>
                  </div>
                  {testResult?.state === 'ok' ? (
                    <span className="flex shrink-0 items-center gap-1 text-xs text-status-success">
                      <CheckCircle2 className="size-3.5" />
                      {t(
                        'auto.components.settings.task.tracker.integration.cards.a2c0015fb8',
                        'Verified'
                      )}
                    </span>
                  ) : null}
                  {testResult?.state === 'error' ? (
                    <span className="flex min-w-0 max-w-[220px] shrink items-center gap-1 truncate text-xs text-destructive">
                      <AlertCircle className="size-3.5 shrink-0" />
                      <span className="truncate">{testResult.error}</span>
                    </span>
                  ) : null}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void handleTest(site.id)}
                    disabled={testing}
                  >
                    {testing ? (
                      <>
                        <LoaderCircle className="mr-1.5 size-3.5 animate-spin" />
                        {t(
                          'auto.components.settings.task.tracker.integration.cards.3e7c10d286',
                          'Testing...'
                        )}
                      </>
                    ) : (
                      t(
                        'auto.components.settings.task.tracker.integration.cards.c24e56c532',
                        'Test'
                      )
                    )}
                  </Button>
                  <button
                    type="button"
                    onClick={() => void handleDisconnect(site.id)}
                    aria-label={t(
                      'auto.components.settings.task.tracker.integration.cards.dd3529015d',
                      'Disconnect {{value0}}',
                      { value0: site.displayName }
                    )}
                    className="rounded-md p-1 text-muted-foreground/50 transition-colors hover:text-destructive"
                  >
                    <Unlink className="size-3.5" />
                  </button>
                </div>
              )
            })}
            <p className="text-2xs text-muted-foreground/70">
              {t(
                'plane.integrationCard.tokenStorageNote',
                'Each connected Plane site stores its API key encrypted locally by the active runtime.'
              )}
            </p>
          </div>
        ) : !checking ? (
          <>
            <p className="text-xs text-muted-foreground">{credentialCopy}</p>
            <Button variant="ghost" size="sm" onClick={() => void checkPlaneConnection(true)}>
              {t('auto.components.settings.task.tracker.integration.cards.c90f2ef419', 'Re-check')}
            </Button>
          </>
        ) : null}
      </IntegrationCardDetails>

      <PlaneConnectDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onConnected={() => setTestResultBySite({})}
        overlayClassName="z-[110]"
        contentClassName="z-[120]"
      />
    </IntegrationCardShell>
  )
}
