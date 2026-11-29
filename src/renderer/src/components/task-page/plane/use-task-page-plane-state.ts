import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/store/index'
import {
  PLANE_STATE_GROUPS,
  type PlaneIssue,
  type PlaneProject,
  type PlaneSiteSelection,
  type PlaneStateGroup
} from '../../../../../shared/plane/plane-types'

export type PlaneIssueGroup = {
  group: PlaneStateGroup
  issues: PlaneIssue[]
}

export function useTaskPagePlaneState({
  connected,
  siteId
}: {
  connected: boolean
  siteId: PlaneSiteSelection | null
}) {
  const listPlaneProjects = useAppStore((s) => s.listPlaneProjects)
  const listPlaneIssues = useAppStore((s) => s.listPlaneIssues)

  const [projects, setProjects] = useState<PlaneProject[]>([])
  const [selectedProjectKey, setSelectedProjectKey] = useState<string>('all')
  const [searchInput, setSearchInput] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [issues, setIssues] = useState<PlaneIssue[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [refreshNonce, setRefreshNonce] = useState(0)
  const [selectedIssue, setSelectedIssue] = useState<PlaneIssue | null>(null)

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      setDebouncedSearch(searchInput.trim())
    }, 250)
    return () => globalThis.clearTimeout(timer)
  }, [searchInput])

  useEffect(() => {
    if (!connected) {
      setProjects([])
      setSelectedProjectKey('all')
      return
    }
    let cancelled = false
    void listPlaneProjects(siteId ?? undefined)
      .then((nextProjects) => {
        if (cancelled) {
          return
        }
        setProjects(nextProjects)
        setSelectedProjectKey((current) =>
          current === 'all' ||
          nextProjects.some((p) => p.identifier === current || p.id === current)
            ? current
            : 'all'
        )
      })
      .catch(() => {
        if (!cancelled) {
          setProjects([])
        }
      })
    return () => {
      cancelled = true
    }
  }, [connected, listPlaneProjects, refreshNonce, siteId])

  useEffect(() => {
    if (!connected) {
      setIssues([])
      setError(null)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    void listPlaneIssues({
      siteId: siteId ?? undefined,
      projectIdOrKey: selectedProjectKey === 'all' ? undefined : selectedProjectKey,
      search: debouncedSearch || undefined,
      limit: 100,
      strict: true
    })
      .then((nextIssues) => {
        if (cancelled) {
          return
        }
        setIssues(nextIssues)
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (cancelled) {
          return
        }
        setError(err instanceof Error ? err.message : 'Failed to load Plane issues.')
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [connected, debouncedSearch, listPlaneIssues, refreshNonce, selectedProjectKey, siteId])

  const groupedIssues = useMemo<PlaneIssueGroup[]>(() => {
    const byGroup = new Map<PlaneStateGroup, PlaneIssue[]>()
    for (const group of PLANE_STATE_GROUPS) {
      byGroup.set(group, [])
    }
    for (const issue of issues) {
      const list = byGroup.get(issue.state.group)
      if (list) {
        list.push(issue)
      } else {
        byGroup.get('backlog')?.push(issue)
      }
    }
    return PLANE_STATE_GROUPS.map((group) => ({
      group,
      issues: byGroup.get(group) ?? []
    })).filter((entry) => entry.issues.length > 0)
  }, [issues])

  const refresh = useCallback(() => {
    setRefreshNonce((n) => n + 1)
  }, [])

  const patchLocalIssue = useCallback((updated: PlaneIssue) => {
    setIssues((prev) =>
      prev.map((item) =>
        item.key === updated.key && item.siteId === updated.siteId ? updated : item
      )
    )
    setSelectedIssue((prev) =>
      prev && prev.key === updated.key && prev.siteId === updated.siteId ? updated : prev
    )
  }, [])

  return {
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
  }
}
