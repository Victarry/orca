import { describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import { getDefaultOnboardingState } from '../../../../shared/onboarding/onboarding-defaults'
import { normalizeLoadedUiState } from './normalize-loaded-ui-state'

describe('normalizeLoadedUiState plane-issue backfill migration', () => {
  it('backfills plane-issue once for existing profiles missing the migration marker', () => {
    const defaults = getDefaultPersistedState('/tmp/orca-test-home')
    const parsed = getDefaultPersistedState('/tmp/orca-test-home')
    parsed.ui = {
      ...defaults.ui,
      worktreeCardProperties: ['status', 'unread', 'issue', 'linear-issue', 'jira-issue', 'host'],
      _inlineAgentsDefaultedForAllUsers: true,
      _expandedWorktreeCardPropertiesDefaulted: true,
      _jiraIssueWorktreeCardPropertyDefaulted: true,
      _hostWorktreeCardPropertyDefaulted: true,
      _planeIssueWorktreeCardPropertyDefaulted: undefined
    }
    const markNeedsSave = vi.fn()

    const normalized = normalizeLoadedUiState(
      parsed,
      defaults,
      getDefaultOnboardingState(),
      false,
      false,
      markNeedsSave
    )

    expect(normalized.worktreeCardProperties).toContain('plane-issue')
    expect(normalized._planeIssueWorktreeCardPropertyDefaulted).toBe(true)
    expect(markNeedsSave).toHaveBeenCalled()
  })

  it('preserves an explicit user uncheck of plane-issue once the migration marker is stamped', () => {
    const defaults = getDefaultPersistedState('/tmp/orca-test-home')
    const parsed = getDefaultPersistedState('/tmp/orca-test-home')
    parsed.ui = {
      ...defaults.ui,
      worktreeCardProperties: ['status', 'unread', 'issue', 'linear-issue', 'jira-issue', 'host'],
      _inlineAgentsDefaultedForAllUsers: true,
      _expandedWorktreeCardPropertiesDefaulted: true,
      _jiraIssueWorktreeCardPropertyDefaulted: true,
      _planeIssueWorktreeCardPropertyDefaulted: true,
      _hostWorktreeCardPropertyDefaulted: true
    }

    const normalized = normalizeLoadedUiState(
      parsed,
      defaults,
      getDefaultOnboardingState(),
      false,
      false,
      vi.fn()
    )

    expect(normalized.worktreeCardProperties).not.toContain('plane-issue')
    expect(normalized._planeIssueWorktreeCardPropertyDefaulted).toBe(true)
  })
})
