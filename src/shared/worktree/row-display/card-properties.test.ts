import { describe, expect, it } from 'vitest'
import {
  DEFAULT_WORKTREE_CARD_PROPERTIES,
  getWorktreeCardDetails,
  normalizeWorktreeCardProperties,
  TASK_WORKTREE_CARD_PROPERTIES,
  WORKTREE_CARD_PROPERTIES
} from './card-properties'

describe('worktree card properties with plane-issue', () => {
  it('includes plane-issue in task, default, and canonical card properties', () => {
    expect(TASK_WORKTREE_CARD_PROPERTIES).toContain('plane-issue')
    expect(DEFAULT_WORKTREE_CARD_PROPERTIES).toContain('plane-issue')
    expect(WORKTREE_CARD_PROPERTIES).toContain('plane-issue')
    expect(normalizeWorktreeCardProperties(undefined)).toContain('plane-issue')
    expect(normalizeWorktreeCardProperties(['plane-issue', 'jira-issue'])).toEqual([
      'status',
      'unread',
      'jira-issue',
      'plane-issue'
    ])
  })

  it('tracks planeIssue independently from GitHub issue and Jira issue toggles', () => {
    const planeOnly = getWorktreeCardDetails(['status', 'unread', 'plane-issue'], {
      compactWorktreeCards: false,
      newCardStyle: true
    })
    expect(planeOnly.issue).toBe(false)
    expect(planeOnly.jiraIssue).toBe(false)
    expect(planeOnly.planeIssue).toBe(true)

    const withoutPlane = getWorktreeCardDetails(['status', 'unread', 'issue', 'jira-issue'], {
      compactWorktreeCards: false,
      newCardStyle: true
    })
    expect(withoutPlane.issue).toBe(true)
    expect(withoutPlane.jiraIssue).toBe(true)
    expect(withoutPlane.planeIssue).toBe(false)
  })
})
