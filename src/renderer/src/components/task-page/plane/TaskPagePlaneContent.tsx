import { useCallback, useMemo, useState } from 'react'
import { FolderOpen, LoaderCircle, Play, Plus, RefreshCw, Search } from 'lucide-react'
import { PlaneIcon } from '@/components/icons/PlaneIcon'
import { PlaneConnectDialog } from '@/components/integrations/task-trackers/plane-connect-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  findPlaneIssueWorkspaceAttachment,
  openComposerForPlaneIssue,
  openPlaneIssueWorkspaceOrStart
} from '@/lib/work-items/plane/plane-issue-workspace-open'
import { folderWorkspaceToWorktree } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { PlaneIssue, PlaneStateGroup } from '../../../../../shared/plane/plane-types'
import { formatRelativeTime } from '../task-page-source-context'
import type { TaskPageComposerActionsModel } from '../use-task-page-composer-actions'
import { PlaneCreateIssueDialog } from './PlaneCreateIssueDialog'
import { PlaneIssueDetailSheet } from './PlaneIssueDetailSheet'
import { useTaskPagePlaneState } from './use-task-page-plane-state'

function stateGroupLabel(group: PlaneStateGroup, t: ReturnType<typeof useTranslate>): string {
  switch (group) {
    case 'started':
      return t('plane.group.started', 'In Progress')
    case 'unstarted':
      return t('plane.group.unstarted', 'Todo')
    case 'backlog':
      return t('plane.group.backlog', 'Backlog')
    case 'completed':
      return t('plane.group.completed', 'Completed')
    case 'cancelled':
      return t('plane.group.cancelled', 'Cancelled')
  }
}

export function TaskPagePlaneContent({
  model
}: {
  model: TaskPageComposerActionsModel
}): React.JSX.Element {
  const t = useTranslate()
  const {
    planeStatus,
    planeStatusReady,
    planeConnected,
    selectedPlaneSiteId,
    planeTaskSourceContext,
    hideTaskSource,
    allWorktrees,
    folderWorkspaces
  } = model

  const [connectOpen, setConnectOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)

  const {
    projects,
    selectedProjectKey,
    setSelectedProjectKey,
    searchInput,
    setSearchInput,
    issues,
    groupedIssues,
    loading,
    error,
    selectedIssue,
    setSelectedIssue,
    refresh,
    patchLocalIssue
  } = useTaskPagePlaneState({
    connected: planeConnected,
    siteId: selectedPlaneSiteId
  })

  const attachmentWorkspaces = useMemo(
    () => [...allWorktrees, ...folderWorkspaces.map(folderWorkspaceToWorktree)],
    [allWorktrees, folderWorkspaces]
  )

  const handleOpenOrStart = useCallback(
    (issue: PlaneIssue) => {
      openPlaneIssueWorkspaceOrStart(issue, () => {
        openComposerForPlaneIssue(issue, planeTaskSourceContext)
      })
    },
    [planeTaskSourceContext]
  )

  const selectedAttachedWorkspace = useMemo(
    () =>
      selectedIssue ? findPlaneIssueWorkspaceAttachment(attachmentWorkspaces, selectedIssue) : null,
    [attachmentWorkspaces, selectedIssue]
  )

  if (!planeStatusReady) {
    return (
      <div className="mt-4 flex items-center justify-center py-14">
        <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
      </div>
    )
  }

  if (!planeConnected) {
    return (
      <>
        <div className="mt-4 flex flex-col items-center justify-center rounded-md border border-border/50 bg-muted/50 px-6 py-14 text-center shadow-sm">
          <PlaneIcon className="mb-4 size-8 text-muted-foreground/60" />
          <p className="text-base font-medium text-foreground">
            {t('plane.taskPage.connectTitle', 'Connect your self-hosted Plane instance')}
          </p>
          <p className="mt-2 max-w-sm text-sm text-muted-foreground">
            {t(
              'plane.taskPage.connectDescription',
              'Browse issues, update states, comment, and launch linked workspaces directly from Plane.'
            )}
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <Button onClick={() => setConnectOpen(true)}>
              {t('plane.taskPage.connectButton', 'Connect Plane')}
            </Button>
            <Button variant="outline" onClick={() => hideTaskSource('plane', 'Plane')}>
              {t('plane.taskPage.hideButton', 'Hide Plane')}
            </Button>
          </div>
        </div>
        <PlaneConnectDialog
          open={connectOpen}
          onOpenChange={setConnectOpen}
          onConnected={refresh}
        />
      </>
    )
  }

  return (
    <>
      <div className="mt-3 flex min-h-0 max-h-full flex-1 flex-col overflow-hidden rounded-md border border-border/50 bg-background shadow-sm">
        <div className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-border/50 bg-muted/35 px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
              {t('plane.taskPage.heading', 'Plane issues')}
            </span>
            <Select value={selectedProjectKey} onValueChange={setSelectedProjectKey}>
              <SelectTrigger className="h-7 w-[190px] bg-background text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {t('plane.taskPage.allProjects', 'All projects')}
                </SelectItem>
                {projects.map((project) => (
                  <SelectItem key={project.id} value={project.identifier}>
                    {project.identifier} · {project.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder={t('plane.taskPage.searchPlaceholder', 'Search Plane issues...')}
                className="h-7 w-[220px] bg-background pl-8 text-xs"
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-2xs text-muted-foreground">
              {t('plane.taskPage.shownCount', '{{count}} shown', { count: issues.length })}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              onClick={refresh}
              disabled={loading}
            >
              <RefreshCw className={`size-3 ${loading ? 'animate-spin' : ''}`} />
              {t('plane.taskPage.refresh', 'Refresh')}
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-7 gap-1 px-2.5 text-xs"
              onClick={() => setCreateOpen(true)}
              disabled={projects.length === 0}
            >
              <Plus className="size-3" />
              {t('plane.taskPage.newIssue', 'New issue')}
            </Button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto scrollbar-sleek">
          {planeStatus.credentialError ? (
            <div className="border-b border-border px-4 py-3 text-sm text-destructive">
              {planeStatus.credentialError}
            </div>
          ) : null}
          {!planeStatus.credentialError && error ? (
            <div className="border-b border-border px-4 py-3 text-sm text-destructive">{error}</div>
          ) : null}

          {loading && issues.length === 0 ? (
            <div className="divide-y divide-border/50">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div key={idx} className="px-4 py-3">
                  <div className="h-4 w-3/4 animate-pulse rounded bg-muted/70" />
                  <div className="mt-2 h-3 w-1/2 animate-pulse rounded bg-muted/50" />
                </div>
              ))}
            </div>
          ) : null}

          {!loading && groupedIssues.length === 0 && !error && !planeStatus.credentialError ? (
            <div className="px-4 py-12 text-center">
              <p className="text-sm font-medium text-foreground">
                {t('plane.taskPage.emptyTitle', 'No Plane issues found')}
              </p>
              <p className="mt-1.5 text-xs text-muted-foreground">
                {searchInput.trim()
                  ? t('plane.taskPage.emptySearch', 'Try a different search query or project.')
                  : t('plane.taskPage.emptyDefault', 'Create an issue or select another project.')}
              </p>
            </div>
          ) : null}

          {groupedIssues.map(({ group, issues: groupItems }) => (
            <div key={group} className="border-b border-border/50 last:border-b-0">
              <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border/40 bg-muted/40 px-4 py-1.5 text-2xs font-medium uppercase tracking-wider text-muted-foreground backdrop-blur-xs">
                <span>{stateGroupLabel(group, t)}</span>
                <span>{groupItems.length}</span>
              </div>
              <div className="divide-y divide-border/40">
                {groupItems.map((issue) => {
                  const attached = findPlaneIssueWorkspaceAttachment(attachmentWorkspaces, issue)
                  return (
                    <div
                      key={`${issue.siteId ?? ''}:${issue.id}`}
                      className="group flex items-center justify-between gap-3 px-4 py-2.5 transition hover:bg-muted/35"
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedIssue(issue)}
                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                      >
                        <span
                          className="size-2 shrink-0 rounded-full"
                          style={{ backgroundColor: issue.state.color || 'currentColor' }}
                          title={issue.state.name}
                        />
                        <span className="shrink-0 font-mono text-xs font-medium text-muted-foreground">
                          {issue.key}
                        </span>
                        <span className="min-w-0 truncate text-sm text-foreground">
                          {issue.title}
                        </span>
                        {issue.priority !== 'none' ? (
                          <span className="hidden shrink-0 rounded border border-border/60 px-1.5 py-0.5 text-[10px] capitalize text-muted-foreground sm:inline">
                            {issue.priority}
                          </span>
                        ) : null}
                      </button>

                      <div className="flex shrink-0 items-center gap-2">
                        <span className="hidden text-2xs text-muted-foreground md:inline">
                          {issue.state.name}
                        </span>
                        <span className="hidden text-2xs text-muted-foreground lg:inline">
                          {formatRelativeTime(issue.updatedAt)}
                        </span>
                        <Button
                          type="button"
                          size="sm"
                          variant={attached ? 'secondary' : 'outline'}
                          className="h-6 gap-1 px-2 text-2xs"
                          onClick={() => handleOpenOrStart(issue)}
                        >
                          {attached ? (
                            <>
                              <FolderOpen className="size-3" />
                              {t('plane.taskPage.openWorkspace', 'Workspace')}
                            </>
                          ) : (
                            <>
                              <Play className="size-3" />
                              {t('plane.taskPage.startWorkspace', 'Start')}
                            </>
                          )}
                        </Button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      </div>

      <PlaneIssueDetailSheet
        issue={selectedIssue}
        attachedWorkspace={selectedAttachedWorkspace}
        onOpenOrStart={handleOpenOrStart}
        onIssueUpdated={patchLocalIssue}
        onClose={() => setSelectedIssue(null)}
      />

      <PlaneConnectDialog open={connectOpen} onOpenChange={setConnectOpen} onConnected={refresh} />

      <PlaneCreateIssueDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        projects={projects}
        defaultProjectKey={selectedProjectKey}
        siteId={selectedPlaneSiteId ?? undefined}
        onCreated={() => refresh()}
      />
    </>
  )
}
