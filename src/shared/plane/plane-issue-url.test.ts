import { describe, expect, it } from 'vitest'
import {
  buildPlaneIssueBrowseUrl,
  getMatchingPlaneSites,
  normalizePlaneBaseUrl,
  parsePlaneIssueKey,
  parsePlaneIssueUrl
} from './plane-issue-url'
import { plainTextToPlaneHtml, stripPlaneHtml } from './plane-html'
import {
  getWorkspaceReferenceIdentity,
  matchesWorkspaceReferenceQuery,
  parseWorkspaceReferenceQuery,
  parseWorkspaceReferenceUrl
} from '../workspace-attachments/workspace-reference-identity'
import { normalizeWorkspaceAttachments } from '../workspace-attachments/workspace-attachment-normalization'

describe('plane-issue-url & reference identity', () => {
  it('allows http and https self-hosted origins without credentials', () => {
    expect(normalizePlaneBaseUrl('http://172.27.133.112:18880/')).toBe(
      'http://172.27.133.112:18880'
    )
    expect(normalizePlaneBaseUrl('https://plane.example.internal/sub/')).toBe(
      'https://plane.example.internal/sub'
    )
    expect(() => normalizePlaneBaseUrl('http://user:pass@172.27.133.112:18880')).toThrow()
    expect(() => normalizePlaneBaseUrl('ftp://172.27.133.112:18880')).toThrow()
  })

  it('parses standard Plane CE project issue URLs and browse short links', () => {
    const projectUrl = parsePlaneIssueUrl(
      'http://172.27.133.112:18880/agentic-rl-dev/projects/5be1aab1-53aa-579c-b3d7-8b5582e59e8e/issues/a7726434-5c1b-4968-8c66-291cb49c66d5'
    )
    expect(projectUrl).toEqual({
      kind: 'project-issue',
      origin: 'http://172.27.133.112:18880',
      basePath: '',
      workspaceSlug: 'agentic-rl-dev',
      projectId: '5be1aab1-53aa-579c-b3d7-8b5582e59e8e',
      issueId: 'a7726434-5c1b-4968-8c66-291cb49c66d5'
    })

    const browseUrl = parsePlaneIssueUrl(
      'http://172.27.133.112:18880/agentic-rl-dev/browse/vic-301/'
    )
    expect(browseUrl).toEqual({
      kind: 'browse',
      origin: 'http://172.27.133.112:18880',
      basePath: '',
      workspaceSlug: 'agentic-rl-dev',
      issueKey: 'VIC-301'
    })
  })

  it('matches sites by origin, basePath, and workspaceSlug', () => {
    const parsed = parsePlaneIssueUrl(
      buildPlaneIssueBrowseUrl('http://172.27.133.112:18880', 'agentic-rl-dev', 'VIC-301')
    )!
    const sites = [
      {
        id: 'site-1',
        baseUrl: 'http://172.27.133.112:18880',
        workspaceSlug: 'agentic-rl-dev',
        displayName: 'Local Plane',
        viewerId: 'u1',
        viewerDisplayName: 'User',
        viewerEmail: null
      },
      {
        id: 'site-2',
        baseUrl: 'http://172.27.133.112:18880',
        workspaceSlug: 'other-ws',
        displayName: 'Other',
        viewerId: 'u1',
        viewerDisplayName: 'User',
        viewerEmail: null
      }
    ]
    expect(getMatchingPlaneSites(parsed, sites).map((s) => s.id)).toEqual(['site-1'])
  })

  it('integrates Plane references cleanly into workspace-reference-identity and normalization', () => {
    const projectAttachment = parseWorkspaceReferenceUrl(
      'http://172.27.133.112:18880/agentic-rl-dev/projects/5be1aab1-53aa-579c-b3d7-8b5582e59e8e/issues/a7726434-5c1b-4968-8c66-291cb49c66d5'
    )
    expect(projectAttachment.provider).toBe('plane')

    const browseAttachment = parseWorkspaceReferenceUrl(
      'http://172.27.133.112:18880/agentic-rl-dev/browse/VIC-301/',
      'plane'
    )
    expect(browseAttachment).toMatchObject({
      provider: 'plane',
      type: 'issue',
      number: 0,
      identifier: 'VIC-301',
      planeIdentifier: 'VIC-301'
    })

    const normalized = normalizeWorkspaceAttachments([browseAttachment])
    expect(normalized).toHaveLength(1)
    expect(getWorkspaceReferenceIdentity(normalized[0])).toContain('"plane"')

    expect(
      matchesWorkspaceReferenceQuery(normalized[0], parseWorkspaceReferenceQuery('VIC-301'))
    ).toBe(true)
    expect(
      matchesWorkspaceReferenceQuery(
        normalized[0],
        parseWorkspaceReferenceQuery('http://172.27.133.112:18880/agentic-rl-dev/browse/VIC-301/')
      )
    ).toBe(true)
  })

  it('parses issue keys and safely encodes/strips Plane HTML', () => {
    expect(parsePlaneIssueKey('vic-301')).toEqual({
      key: 'VIC-301',
      projectIdentifier: 'VIC',
      sequenceId: 301
    })
    expect(parsePlaneIssueKey('VIC-0')).toBeNull()

    const encoded = plainTextToPlaneHtml('Line 1 <script>&"x"\nLine 2\n\nPara 2')
    expect(encoded).toBe('<p>Line 1 &lt;script&gt;&amp;&quot;x&quot;<br />Line 2</p><p>Para 2</p>')
    expect(stripPlaneHtml(encoded)).toBe('Line 1 <script>&"x"\nLine 2\n\nPara 2')
  })
})
