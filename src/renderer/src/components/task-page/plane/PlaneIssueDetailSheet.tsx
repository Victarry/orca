import { useEffect, useState } from 'react'
import { ExternalLink, FolderOpen, LoaderCircle, MessageSquare, Play, Send } from 'lucide-react'
import { toast } from 'sonner'
import { PlaneIcon } from '@/components/icons/PlaneIcon'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle
} from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useAppStore } from '@/store/index'
import type { PlaneComment, PlaneIssue, PlaneState } from '../../../../../shared/plane/plane-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { formatRelativeTime } from '../task-page-source-context'

type PlaneIssueDetailSheetProps = {
  issue: PlaneIssue | null
  attachedWorkspace: Worktree | null
  onOpenOrStart: (issue: PlaneIssue) => void
  onIssueUpdated: (issue: PlaneIssue) => void
  onClose: () => void
}

export function PlaneIssueDetailSheet({
  issue,
  attachedWorkspace,
  onOpenOrStart,
  onIssueUpdated,
  onClose
}: PlaneIssueDetailSheetProps): React.JSX.Element {
  const t = useTranslate()
  const getPlaneIssue = useAppStore((s) => s.getPlaneIssue)
  const listPlaneStates = useAppStore((s) => s.listPlaneStates)
  const getPlaneIssueComments = useAppStore((s) => s.getPlaneIssueComments)
  const updatePlaneIssue = useAppStore((s) => s.updatePlaneIssue)
  const addPlaneIssueComment = useAppStore((s) => s.addPlaneIssueComment)

  const [detail, setDetail] = useState<PlaneIssue | null>(null)
  const [states, setStates] = useState<PlaneState[]>([])
  const [comments, setComments] = useState<PlaneComment[]>([])
  const [loading, setLoading] = useState(false)
  const [updatingState, setUpdatingState] = useState(false)
  const [commentDraft, setCommentDraft] = useState('')
  const [commentSubmitting, setCommentSubmitting] = useState(false)

  const issueKey = issue?.key ?? null
  const issueSiteId = issue?.siteId
  const issueProjectId = issue?.project.id ?? issue?.project.identifier ?? ''

  useEffect(() => {
    if (!issueKey) {
      setDetail(null)
      setStates([])
      setComments([])
      setCommentDraft('')
      return
    }
    let cancelled = false
    setLoading(true)
    setDetail(null)
    setComments([])
    void Promise.all([
      getPlaneIssue(issueKey, issueSiteId).catch(() => null),
      issueProjectId
        ? listPlaneStates(issueProjectId, issueSiteId).catch(() => [])
        : Promise.resolve([]),
      getPlaneIssueComments(issueKey, issueSiteId).catch(() => [])
    ]).then(([freshIssue, nextStates, nextComments]) => {
      if (cancelled) {
        return
      }
      if (freshIssue) {
        setDetail(freshIssue)
        onIssueUpdated(freshIssue)
      }
      setStates(nextStates)
      setComments(nextComments)
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [
    getPlaneIssue,
    getPlaneIssueComments,
    issueKey,
    issueProjectId,
    issueSiteId,
    listPlaneStates,
    onIssueUpdated
  ])

  const displayed = detail ?? issue

  const handleStateChange = async (nextStateId: string): Promise<void> => {
    if (!displayed || updatingState) {
      return
    }
    const targetState = states.find((s) => s.id === nextStateId)
    setUpdatingState(true)
    const result = await updatePlaneIssue(
      displayed.key,
      { stateIdOrName: nextStateId },
      displayed.siteId
    )
    setUpdatingState(false)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    if (targetState) {
      const patched: PlaneIssue = { ...displayed, state: targetState }
      setDetail(patched)
      onIssueUpdated(patched)
    }
    toast.success(t('plane.detail.stateUpdated', 'Plane issue state updated.'))
  }

  const handleAddComment = async (): Promise<void> => {
    const trimmed = commentDraft.trim()
    if (!displayed || !trimmed || commentSubmitting) {
      return
    }
    setCommentSubmitting(true)
    const result = await addPlaneIssueComment(displayed.key, trimmed, displayed.siteId)
    setCommentSubmitting(false)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    setCommentDraft('')
    const freshComments = await getPlaneIssueComments(displayed.key, displayed.siteId).catch(
      () => comments
    )
    setComments(freshComments)
    toast.success(t('plane.detail.commentAdded', 'Comment added to Plane issue.'))
  }

  return (
    <Sheet
      open={Boolean(issue)}
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
        {displayed ? (
          <>
            <SheetHeader className="border-b border-border/50 px-5 py-4">
              <div className="flex items-center justify-between gap-2 pr-6">
                <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                  <PlaneIcon className="size-3.5 shrink-0" />
                  <span className="font-mono font-medium text-foreground">{displayed.key}</span>
                  <span>·</span>
                  <span className="truncate">
                    {displayed.project.name || displayed.project.identifier}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 gap-1 px-2 text-xs"
                    onClick={(event) => openAppHttpLink(displayed.url, { event })}
                  >
                    <ExternalLink className="size-3" />
                    {t('plane.detail.openInPlane', 'Open')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    className="h-7 gap-1 px-2.5 text-xs"
                    onClick={() => onOpenOrStart(displayed)}
                  >
                    {attachedWorkspace ? (
                      <>
                        <FolderOpen className="size-3" />
                        {t('plane.detail.openWorkspace', 'Open workspace')}
                      </>
                    ) : (
                      <>
                        <Play className="size-3" />
                        {t('plane.detail.startWorkspace', 'Start workspace')}
                      </>
                    )}
                  </Button>
                </div>
              </div>
              <SheetTitle className="mt-2 text-left text-base leading-snug">
                {displayed.title}
              </SheetTitle>
              <SheetDescription className="sr-only">
                {t('plane.detail.sheetDescription', 'Plane issue details and comments')}
              </SheetDescription>
            </SheetHeader>

            <div className="flex flex-wrap items-center gap-2 border-b border-border/50 bg-muted/25 px-5 py-2.5 text-xs">
              {states.length > 0 ? (
                <Select
                  value={displayed.state.id}
                  disabled={updatingState}
                  onValueChange={(value) => void handleStateChange(value)}
                >
                  <SelectTrigger className="h-7 w-[170px] text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {states.map((state) => (
                      <SelectItem key={state.id} value={state.id}>
                        {state.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <span className="rounded bg-muted px-2 py-0.5 font-medium">
                  {displayed.state.name}
                </span>
              )}
              {displayed.priority !== 'none' ? (
                <span className="rounded border border-border/60 bg-background px-2 py-0.5 capitalize text-muted-foreground">
                  {displayed.priority}
                </span>
              ) : null}
              {displayed.labels.map((label) => (
                <span
                  key={label.id}
                  className="rounded border border-border/60 bg-background px-2 py-0.5 text-muted-foreground"
                >
                  {label.name}
                </span>
              ))}
              {displayed.assignees.length > 0 ? (
                <span className="text-muted-foreground">
                  {displayed.assignees.map((u) => u.displayName).join(', ')}
                </span>
              ) : null}
            </div>

            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4 scrollbar-sleek">
              {loading ? (
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <LoaderCircle className="size-3.5 animate-spin" />
                  {t('plane.detail.loading', 'Refreshing issue...')}
                </div>
              ) : null}

              <div className="space-y-1.5">
                <h4 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  {t('plane.detail.description', 'Description')}
                </h4>
                {displayed.description ? (
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">
                    {displayed.description}
                  </p>
                ) : (
                  <p className="text-sm italic text-muted-foreground">
                    {t('plane.detail.noDescription', 'No description.')}
                  </p>
                )}
              </div>

              <div className="space-y-3 border-t border-border/50 pt-4">
                <div className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  <MessageSquare className="size-3.5" />
                  <span>
                    {t('plane.detail.comments', 'Comments')} ({comments.length})
                  </span>
                </div>

                {comments.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {t('plane.detail.noComments', 'No comments yet.')}
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {comments.map((comment) => (
                      <div
                        key={comment.id}
                        className="rounded-md border border-border/50 bg-muted/25 px-3 py-2.5 text-sm"
                      >
                        <div className="mb-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                          <span className="font-medium text-foreground">
                            {comment.actor?.displayName ?? t('plane.detail.unknownAuthor', 'User')}
                          </span>
                          <span>{formatRelativeTime(comment.createdAt)}</span>
                        </div>
                        <p className="whitespace-pre-wrap text-sm text-foreground">
                          {comment.body}
                        </p>
                      </div>
                    ))}
                  </div>
                )}

                <div className="space-y-2 pt-1">
                  <Textarea
                    value={commentDraft}
                    onChange={(event) => setCommentDraft(event.target.value)}
                    placeholder={t('plane.detail.commentPlaceholder', 'Write a comment...')}
                    rows={3}
                    disabled={commentSubmitting}
                  />
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      disabled={!commentDraft.trim() || commentSubmitting}
                      onClick={() => void handleAddComment()}
                      className="gap-1.5"
                    >
                      {commentSubmitting ? (
                        <LoaderCircle className="size-3.5 animate-spin" />
                      ) : (
                        <Send className="size-3.5" />
                      )}
                      {t('plane.detail.addComment', 'Add comment')}
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
