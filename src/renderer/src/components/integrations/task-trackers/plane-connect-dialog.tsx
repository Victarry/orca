import { useState } from 'react'
import { AlertCircle, LoaderCircle } from 'lucide-react'
import { PlaneIcon } from '@/components/icons/PlaneIcon'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { taskProviderErrorMessage } from '@/lib/work-items/task-provider-error-copy'
import { useAppStore } from '@/store/index'

type PlaneConnectDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  onConnected?: () => void
  overlayClassName?: string
  contentClassName?: string
}

export function PlaneConnectDialog({
  open,
  onOpenChange,
  onConnected,
  overlayClassName,
  contentClassName
}: PlaneConnectDialogProps): React.JSX.Element {
  const t = useTranslate()
  const connectPlane = useAppStore((s) => s.connectPlane)
  const mountedRef = useMountedRef()

  const [baseUrl, setBaseUrl] = useState('')
  const [workspaceSlug, setWorkspaceSlug] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleOpenChange = (next: boolean): void => {
    if (!next && submitting) {
      return
    }
    if (!next) {
      setError(null)
    }
    onOpenChange(next)
  }

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!baseUrl.trim() || !workspaceSlug.trim() || !apiKey.trim()) {
      setError(
        t(
          'plane.connectDialog.fieldsRequired',
          'Base URL, workspace slug, and API key are required.'
        )
      )
      return
    }
    setSubmitting(true)
    setError(null)
    const result = await connectPlane({
      baseUrl: baseUrl.trim(),
      workspaceSlug: workspaceSlug.trim(),
      apiKey: apiKey.trim(),
      displayName: displayName.trim() || undefined
    })
    if (!mountedRef.current) {
      return
    }
    setSubmitting(false)
    if (!result.ok) {
      setError(taskProviderErrorMessage(result))
      return
    }
    setApiKey('')
    setError(null)
    onConnected?.()
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        overlayClassName={overlayClassName}
        className={contentClassName ? `max-w-md ${contentClassName}` : 'max-w-md'}
      >
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <PlaneIcon className="size-4" />
              {t('plane.connectDialog.title', 'Connect Plane')}
            </span>
          </DialogTitle>
          <DialogDescription>
            {t(
              'plane.connectDialog.description',
              'Connect a self-hosted Plane instance directly over HTTP or HTTPS using a Personal API token.'
            )}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(event) => void handleSubmit(event)} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="plane-base-url">
              {t('plane.connectDialog.baseUrlLabel', 'Plane Base URL')}
            </Label>
            <Input
              id="plane-base-url"
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder={t(
                'plane.connectDialog.baseUrlPlaceholder',
                'http://plane.internal:18880'
              )}
              autoFocus
              disabled={submitting}
              aria-invalid={Boolean(error && !baseUrl.trim())}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="plane-workspace-slug">
              {t('plane.connectDialog.workspaceSlugLabel', 'Workspace slug')}
            </Label>
            <Input
              id="plane-workspace-slug"
              value={workspaceSlug}
              onChange={(event) => setWorkspaceSlug(event.target.value)}
              placeholder={t('plane.connectDialog.workspaceSlugPlaceholder', 'my-workspace')}
              disabled={submitting}
              aria-invalid={Boolean(error && !workspaceSlug.trim())}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="plane-api-key">{t('plane.connectDialog.apiKeyLabel', 'API key')}</Label>
            <Input
              id="plane-api-key"
              type="password"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder={t('plane.connectDialog.apiKeyPlaceholder', 'plane_api_...')}
              disabled={submitting}
              aria-invalid={Boolean(error && !apiKey.trim())}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="plane-display-name">
              {t('plane.connectDialog.displayNameLabel', 'Display name (optional)')}
            </Label>
            <Input
              id="plane-display-name"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              placeholder={t('plane.connectDialog.displayNamePlaceholder', 'Self-hosted Plane')}
              disabled={submitting}
            />
          </div>

          {error ? (
            <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 break-words">{error}</span>
            </div>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => handleOpenChange(false)}
              disabled={submitting}
            >
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? (
                <>
                  <LoaderCircle className="mr-1.5 size-3.5 animate-spin" />
                  {t('plane.connectDialog.connecting', 'Testing & connecting...')}
                </>
              ) : (
                t('plane.connectDialog.submit', 'Test & Connect')
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
