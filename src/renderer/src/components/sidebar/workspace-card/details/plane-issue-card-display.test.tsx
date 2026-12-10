// @vitest-environment happy-dom

import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  WORKSPACE_CARD_DISPLAY_CHOICES,
  WORKSPACE_CARD_PROPERTY_CHOICES
} from '../../../../../../shared/workspace-view/workspace-view-options'
import { getWorktreeCardDetails } from '../../../../../../shared/worktree/row-display/card-properties'
import {
  getWorktreeCardDisplayOptions,
  PROPERTY_OPTIONS
} from '../../worktree-list/controls/sidebar-workspace-option-items'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import { buildWorkspaceCardFacts } from '../template/build-workspace-card-facts'
import { renderWorktreeCardIndicators } from './worktree-card-details-items'
import { useWorktreeCardSecondaryDetails } from './use-worktree-card-secondary-details'
import type { WorktreeCardSecondaryDetailsInputs } from './worktree-card-secondary-details-inputs'

vi.mock('../activity/CacheTimer', () => ({
  usePromptCacheCountdownStartedAt: () => null
}))
vi.mock('../activity/useWorktreeAgentRows', () => ({
  useWorktreeAgentRows: () => []
}))
vi.mock('@/components/bots/use-worktree-bot', () => ({
  useWorktreeBot: () => null
}))

const planeAttachment = {
  type: 'issue' as const,
  provider: 'plane' as const,
  number: 301,
  identifier: 'VIC-301',
  planeIdentifier: 'VIC-301',
  title: 'Native Plane integration',
  url: 'http://172.27.133.112:18880/agentic-rl-dev/browse/VIC-301/'
}

const planeDisplay = {
  identifier: 'VIC-301',
  title: 'Native Plane integration',
  url: planeAttachment.url
}

function makeWorktree(): Worktree {
  const worktree = {
    id: 'wt-plane-1',
    repoId: 'repo-1',
    path: '/tmp/repo-plane',
    branch: 'feat/plane',
    displayName: 'Plane feature',
    isMainWorktree: false,
    isPinned: false,
    isUnread: false,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedWorkItem: {
      provider: 'plane',
      type: 'issue',
      number: 301,
      planeIdentifier: 'VIC-301',
      title: 'VIC-301: Native Plane integration',
      url: planeAttachment.url
    },
    linkedItems: [planeAttachment],
    automationProvenance: undefined,
    cliProvenance: undefined
  } satisfies Partial<Worktree>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies every worktree field read by card details and facts.
  return worktree as unknown as Worktree
}

function runSecondaryDetails(overrides: Partial<WorktreeCardSecondaryDetailsInputs>) {
  const results: ReturnType<typeof useWorktreeCardSecondaryDetails>[] = []
  const worktree = makeWorktree()
  const cardProps = overrides.showPlaneIssue
    ? (['status', 'unread', 'plane-issue'] as const)
    : (['status', 'unread', 'issue', 'jira-issue'] as const)
  const inputs: WorktreeCardSecondaryDetailsInputs = {
    worktree,
    repo: undefined,
    statusPrDisplay: null,
    showStatus: true,
    showIssue: false,
    showLinearIssue: false,
    showJiraIssue: false,
    showPlaneIssue: true,
    showPR: false,
    showAutomation: false,
    showCli: false,
    showBot: false,
    showComment: false,
    showPorts: false,
    issueDisplay: null,
    linearIssue: null,
    linearIssueDisplay: null,
    jiraIssueDisplay: null,
    planeIssueDisplay: planeDisplay,
    prDisplay: null,
    linkedGitLabMR: null,
    linkedBitbucketPR: null,
    linkedAzureDevOpsPR: null,
    linkedGiteaPR: null,
    newCardStyle: true,
    newCardStyleV2: false,
    compactCards: false,
    cardDetails: getWorktreeCardDetails([...cardProps], {
      compactWorktreeCards: false,
      newCardStyle: true
    }),
    agentActivityDisplayMode: 'compact',
    workspacePorts: [],
    openTaskPage: vi.fn(),
    updateWorktreeMeta: vi.fn(async () => ({ ok: true as const })),
    settings: null,
    ...overrides
  }
  function Harness() {
    results.push(useWorktreeCardSecondaryDetails(inputs))
    return null
  }
  const view = render(<Harness />)
  view.unmount()
  const [captured] = results
  if (!captured) {
    throw new Error('Harness did not capture secondary details')
  }
  return captured
}

function makeCardController(options: {
  showIssue: boolean
  showJiraIssue: boolean
  showPlaneIssue: boolean
}): WorktreeCardController {
  const worktree = makeWorktree()
  const cardProps = [
    'status',
    'unread',
    ...(options.showIssue ? (['issue'] as const) : []),
    ...(options.showJiraIssue ? (['jira-issue'] as const) : []),
    ...(options.showPlaneIssue ? (['plane-issue'] as const) : [])
  ]
  const partial = {
    worktree,
    repo: undefined,
    cardProps,
    newCardStyle: true,
    newCardStyleV2: false,
    compactCards: false,
    compactLine: false,
    isFolder: false,
    branch: 'feat/plane',
    visibleCardTitle: 'Plane feature',
    identityDisplay: 'feat/plane',
    detachedHeadDisplay: null,
    isDeleting: false,
    titleRenaming: false,
    hostContextLabel: null,
    isRuntimeDisconnected: false,
    conflictOperation: null,
    remoteBranchConflict: null,
    cacheStartedAt: null,
    hoverReview: null,
    reviewChecks: { total: 0, passed: 0, failed: 0, pending: 0 },
    hoverIssue: null,
    hoverLinearIssue: null,
    hoverJiraIssue: null,
    hoverPlaneIssue: planeDisplay,
    metaIssue: null,
    metaLinearIssue: null,
    metaJiraIssue: null,
    metaPlaneIssue: options.showPlaneIssue ? planeDisplay : null,
    metaReview: null,
    metaComment: null,
    metaAutomationProvenance: null,
    metaCliProvenance: null,
    metaBot: null,
    workspacePorts: [],
    inlineAgentRows: [],
    hasPorts: false,
    hasDetails: true,
    reviewInStatusLane: true,
    showIssue: options.showIssue,
    showLinearIssue: false,
    showJiraIssue: options.showJiraIssue,
    showPlaneIssue: options.showPlaneIssue,
    showPR: false,
    referenceDetails: new Map(),
    lineageChildCount: 0,
    lineageCollapsed: false,
    showLineageChildChip: false,
    isActive: false,
    inPinnedSection: false,
    hideRepoBadge: false,
    showProjectName: false,
    affiliateListMode: false,
    showDeleteQuickAction: false,
    projectGroups: [],
    settings: undefined,
    agentActivityDisplayMode: 'compact'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies every WorktreeCardController field read by renderWorktreeCardIndicators and buildWorkspaceCardFacts.
  return partial as unknown as WorktreeCardController
}

describe('independent Plane issues card display toggle', () => {
  it('exposes plane-issue in both Show properties and Card display menus', () => {
    expect(WORKSPACE_CARD_PROPERTY_CHOICES.some((choice) => choice.id === 'plane-issue')).toBe(true)
    expect(WORKSPACE_CARD_DISPLAY_CHOICES.some((choice) => choice.id === 'plane-issue')).toBe(true)
    expect(PROPERTY_OPTIONS.find((option) => option.id === 'plane-issue')?.label).toBe(
      'Plane issue'
    )
    expect(
      getWorktreeCardDisplayOptions('branch').find((option) => option.id === 'plane-issue')?.label
    ).toBe('Plane issues')
  })

  it('shows Plane issue badge when GitHub and Jira are off but Plane is on', () => {
    const secondary = runSecondaryDetails({
      showIssue: false,
      showJiraIssue: false,
      showPlaneIssue: true
    })
    expect(secondary.metaPlaneIssue).toEqual(planeDisplay)
    expect(secondary.hoverPlaneIssue).toEqual(planeDisplay)

    const card = makeCardController({
      showIssue: false,
      showJiraIssue: false,
      showPlaneIssue: true
    })
    const facts = buildWorkspaceCardFacts(card)
    expect(facts.options.show.issue).toBe(false)
    expect(facts.options.show.jiraIssue).toBe(false)
    expect(facts.options.show.planeIssue).toBe(true)
    expect(facts.links.planeIssue).toBe(true)

    const indicators = renderWorktreeCardIndicators(card)
    const { container } = render(indicators!)
    expect(container.textContent).toContain('VIC-301')
  })

  it('hides Plane issue badge when Plane is off even if GitHub and Jira are on', () => {
    const secondary = runSecondaryDetails({
      showIssue: true,
      showJiraIssue: true,
      showPlaneIssue: false
    })
    expect(secondary.metaPlaneIssue).toBeNull()
    expect(secondary.hoverPlaneIssue).toEqual(planeDisplay)

    const card = makeCardController({
      showIssue: true,
      showJiraIssue: true,
      showPlaneIssue: false
    })
    const facts = buildWorkspaceCardFacts(card)
    expect(facts.options.show.issue).toBe(true)
    expect(facts.options.show.jiraIssue).toBe(true)
    expect(facts.options.show.planeIssue).toBe(false)
    expect(facts.links.planeIssue).toBe(true)

    const indicators = renderWorktreeCardIndicators(card)
    const { container } = render(indicators!)
    expect(container.textContent).not.toContain('VIC-301')
  })
})
