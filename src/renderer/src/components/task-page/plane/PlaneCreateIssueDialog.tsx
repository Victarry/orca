import { useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import {
  PLANE_PRIORITIES,
  type PlaneIssue,
  type PlanePriority,
  type PlaneProject
} from '../../../../../shared/plane/plane-types'

type PlaneCreateIssueDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  projects: readonly PlaneProject[]
  defaultProjectKey?: string
  siteId?: string
  onCreated: (issue?: PlaneIssue) => void
}

export function PlaneCreateIssueDialog({
  open,
  onOpenChange,
  projects,
  defaultProjectKey,
  siteId,
  onCreated
}: PlaneCreateIssueDialogProps): React.JSX.Element {
  const t = useTranslate()
  const createPlaneIssue = useAppStore((s) => s.createPlaneIssue)

  const initialProject =
    defaultProjectKey && defaultProjectKey !== 'all'
      ? defaultProjectKey
      : (projects[0]?.identifier ?? '')

  const [projectKey, setProjectKey] = useState(initialProject)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [priority, setPriority] = useState<PlanePriority>('none')
  const [submitting, setSubmitting] = useState(false)

  const effectiveProjectKey =
    projectKey && projects.some((p) => p.identifier === projectKey) ? projectKey : initialProject

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!effectiveProjectKey || !title.trim() || submitting) {
      return
    }
    setSubmitting(true)
    const result = await createPlaneIssue({
      siteId: siteId && siteId !== 'all' ? siteId : undefined,
      projectIdOrKey: effectiveProjectKey,
      title: title.trim(),
      description: description.trim() || undefined,
      priority
    })
    setSubmitting(false)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    toast.success(
      t('plane.createDialog.created', 'Created Plane issue {{key}}.', { key: result.key })
    )
    setTitle('')
    setDescription('')
    setPriority('none')
    onCreated(result.issue)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !submitting && onOpenChange(next)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <PlaneIcon className="size-4" />
              {t('plane.createDialog.title', 'Create Plane issue')}
            </span>
          </DialogTitle>
          <DialogDescription>
            {t('plane.createDialog.description', 'Create a new work item in your Plane project.')}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(event) => void handleSubmit(event)} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>{t('plane.createDialog.projectLabel', 'Project')}</Label>
              <Select
                value={effectiveProjectKey}
                onValueChange={setProjectKey}
                disabled={submitting || projects.length === 0}
              >
                <SelectTrigger>
                  <SelectValue
                    placeholder={t('plane.createDialog.selectProject', 'Select project')}
                  />
                </SelectTrigger>
                <SelectContent>
                  {projects.map((project) => (
                    <SelectItem key={project.id} value={project.identifier}>
                      {project.identifier} · {project.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>{t('plane.createDialog.priorityLabel', 'Priority')}</Label>
              <Select
                value={priority}
                onValueChange={(value) => {
                  const matched = PLANE_PRIORITIES.find((entry) => entry === value)
                  if (matched) {
                    setPriority(matched)
                  }
                }}
                disabled={submitting}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PLANE_PRIORITIES.map((value) => (
                    <SelectItem key={value} value={value}>
                      {value.charAt(0).toUpperCase() + value.slice(1)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="plane-create-title">
              {t('plane.createDialog.titleLabel', 'Title')}
            </Label>
            <Input
              id="plane-create-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t('plane.createDialog.titlePlaceholder', 'Issue title')}
              autoFocus
              disabled={submitting}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="plane-create-description">
              {t('plane.createDialog.descriptionLabel', 'Description (optional)')}
            </Label>
            <Textarea
              id="plane-create-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder={t('plane.createDialog.descriptionPlaceholder', 'Add details...')}
              rows={4}
              disabled={submitting}
            />
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button type="submit" disabled={submitting || !effectiveProjectKey || !title.trim()}>
              {submitting ? (
                <>
                  <LoaderCircle className="mr-1.5 size-3.5 animate-spin" />
                  {t('plane.createDialog.creating', 'Creating...')}
                </>
              ) : (
                t('plane.createDialog.submit', 'Create issue')
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
