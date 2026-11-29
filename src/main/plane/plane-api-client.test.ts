import type * as NodeOs from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { homedirMock } = vi.hoisted(() => ({
  homedirMock: vi.fn<() => string>()
}))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return { ...actual, homedir: homedirMock }
})

import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import {
  addPlaneIssueComment,
  clearPlaneMetadataCache,
  connectPlane,
  createPlaneIssue,
  disconnectPlane,
  getPlaneIssue,
  getPlaneIssueComments,
  getPlaneStatus,
  listPlaneIssues,
  updatePlaneIssue
} from './plane-api-client'
import { isPlaneRecord, setPlaneHttpTestHooks } from './plane-http'
import { resetPlaneSiteStoreCaches } from './plane-site-store'

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers }
  })
}

describe('plane-api-client', () => {
  let tempHome: string

  beforeEach(() => {
    tempHome = mkdtempSync(join(tmpdir(), 'orca-plane-test-'))
    homedirMock.mockReturnValue(tempHome)
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (plainText) => Buffer.from(`enc:${plainText}`, 'utf-8'),
      decryptString: (cipher) => {
        const text = cipher.toString('utf-8')
        if (!text.startsWith('enc:')) {
          throw new Error('corrupt')
        }
        return text.slice(4)
      },
      describeProtectionGap: () => null
    })
    resetPlaneSiteStoreCaches()
    clearPlaneMetadataCache()
  })

  afterEach(() => {
    setPlaneHttpTestHooks({})
    resetPlaneSiteStoreCaches()
    clearPlaneMetadataCache()
    _resetSecretStoreForTests()
    rmSync(tempHome, { recursive: true, force: true })
  })

  it('connects over http, retries HTTP 429 with backoff, lists/fetches/mutates issues, and never leaks apiKey', async () => {
    const secretKey = 'plane_api_test_secret_value_do_not_leak'
    const calls: { method: string; url: string; body?: unknown }[] = []
    let rateLimitedOnce = false

    const projectId = '5be1aab1-53aa-579c-b3d7-8b5582e59e8e'
    const issueId = 'a7726434-5c1b-4968-8c66-291cb49c66d5'
    const stateStartedId = 'state-started'
    const stateDoneId = 'state-done'

    setPlaneHttpTestHooks({
      sleep: async () => {},
      fetch: async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString()
        const method = init?.method ?? 'GET'
        const headers = new Headers(init?.headers)
        expect(headers.get('X-API-Key')).toBe(secretKey)
        const parsedBody =
          typeof init?.body === 'string' && init.body ? JSON.parse(init.body) : undefined
        calls.push({ method, url, body: parsedBody })

        const parsedUrl = new URL(url)
        const path = parsedUrl.pathname

        if (path === '/api/v1/users/me/') {
          return jsonResponse({
            id: 'user-1',
            display_name: 'Alice',
            email: 'alice@example.internal'
          })
        }
        if (path === '/api/v1/workspaces/demo-workspace/projects/') {
          if (!rateLimitedOnce && parsedUrl.searchParams.get('per_page') !== '1') {
            rateLimitedOnce = true
            return jsonResponse({ detail: 'throttled' }, 429, { 'Retry-After': '1' })
          }
          return jsonResponse({
            results: [{ id: projectId, identifier: 'VIC', name: 'Victarry' }],
            next_page_results: false
          })
        }
        if (path === `/api/v1/workspaces/demo-workspace/projects/${projectId}/states/`) {
          return jsonResponse({
            results: [
              { id: stateStartedId, name: 'In Progress', group: 'started', color: '#eab308' },
              { id: stateDoneId, name: 'Done', group: 'completed', color: '#22c55e' }
            ],
            next_page_results: false
          })
        }
        if (path === `/api/v1/workspaces/demo-workspace/projects/${projectId}/labels/`) {
          return jsonResponse({
            results: [{ id: 'lbl-1', name: 'infra', color: '#059669' }],
            next_page_results: false
          })
        }
        if (path === `/api/v1/workspaces/demo-workspace/projects/${projectId}/members/`) {
          return jsonResponse([
            { id: 'user-1', display_name: 'Alice', email: 'alice@example.internal' }
          ])
        }
        if (
          path === `/api/v1/workspaces/demo-workspace/projects/${projectId}/work-items/` &&
          method === 'GET'
        ) {
          return jsonResponse({
            results: [
              {
                id: issueId,
                sequence_id: 301,
                name: 'Integrate Plane CE',
                description_html: '<p>Hello <b>Plane</b></p>',
                state: stateStartedId,
                priority: 'high',
                labels: ['lbl-1'],
                assignees: ['user-1'],
                created_at: '2026-11-27T10:00:00Z',
                updated_at: '2026-11-27T16:38:33Z'
              }
            ],
            next_page_results: false
          })
        }
        if (path === '/api/v1/workspaces/demo-workspace/work-items/VIC-301/') {
          return jsonResponse({
            id: issueId,
            sequence_id: 301,
            name: 'Integrate Plane CE',
            description_html: '<p>Hello <b>Plane</b></p>',
            state: { id: stateStartedId, name: 'In Progress', group: 'started', color: '#eab308' },
            priority: 'high',
            labels: [{ id: 'lbl-1', name: 'infra', color: '#059669' }],
            assignees: [{ id: 'user-1', display_name: 'Alice' }],
            created_at: '2026-11-27T10:00:00Z',
            updated_at: '2026-11-27T16:38:33Z'
          })
        }
        if (
          path ===
            `/api/v1/workspaces/demo-workspace/projects/${projectId}/work-items/${issueId}/` &&
          method === 'PATCH'
        ) {
          return jsonResponse({ id: issueId, sequence_id: 301, state: stateDoneId })
        }
        if (
          path === `/api/v1/workspaces/demo-workspace/projects/${projectId}/work-items/` &&
          method === 'POST'
        ) {
          return jsonResponse({
            id: 'new-issue-uuid',
            sequence_id: 302,
            name: isPlaneRecord(parsedBody) ? parsedBody.name : '',
            state: stateStartedId,
            priority: 'medium',
            labels: [],
            assignees: [],
            created_at: '2026-11-28T00:00:00Z',
            updated_at: '2026-11-28T00:00:00Z'
          })
        }
        if (
          path ===
            `/api/v1/workspaces/demo-workspace/projects/${projectId}/work-items/${issueId}/comments/` &&
          method === 'POST'
        ) {
          return jsonResponse({ id: 'cmt-1' })
        }
        if (
          path ===
            `/api/v1/workspaces/demo-workspace/projects/${projectId}/work-items/${issueId}/comments/` &&
          method === 'GET'
        ) {
          return jsonResponse({
            results: [
              {
                id: 'cmt-1',
                comment_html: '<p>Done &amp; verified</p>',
                actor: 'user-1',
                created_at: '2026-11-28T01:00:00Z'
              }
            ],
            next_page_results: false
          })
        }
        return jsonResponse({ detail: `unexpected ${method} ${path}` }, 404)
      }
    })

    const connected = await connectPlane({
      baseUrl: 'http://plane.internal:18880',
      workspaceSlug: 'demo-workspace',
      apiKey: secretKey,
      displayName: 'Self-Hosted Plane'
    })
    expect(connected.ok, connected.ok ? '' : connected.error).toBe(true)

    const status = await getPlaneStatus()
    expect(status.connected).toBe(true)
    expect(JSON.stringify(status)).not.toContain(secretKey)

    const issues = await listPlaneIssues({ projectIdOrKey: 'VIC' })
    expect(rateLimitedOnce).toBe(true)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({
      key: 'VIC-301',
      title: 'Integrate Plane CE',
      description: 'Hello Plane',
      priority: 'high',
      url: 'http://plane.internal:18880/demo-workspace/browse/VIC-301/'
    })

    const detail = await getPlaneIssue('VIC-301')
    expect(detail?.key).toBe('VIC-301')
    expect(detail?.state.name).toBe('In Progress')

    const updated = await updatePlaneIssue('VIC-301', { stateIdOrName: 'Done' })
    expect(updated).toEqual({ ok: true })
    const patchCall = calls.find((c) => c.method === 'PATCH')
    expect(patchCall?.body).toEqual({ state: stateDoneId })

    const created = await createPlaneIssue({
      projectIdOrKey: 'VIC',
      title: 'Follow-up task',
      priority: 'medium'
    })
    expect(created.ok).toBe(true)
    if (created.ok) {
      expect(created.key).toBe('VIC-302')
    }

    const addedComment = await addPlaneIssueComment('VIC-301', 'Done & verified')
    expect(addedComment.ok).toBe(true)

    const comments = await getPlaneIssueComments('VIC-301')
    expect(comments).toHaveLength(1)
    expect(comments[0]).toMatchObject({
      id: 'cmt-1',
      body: 'Done & verified',
      actor: { id: 'user-1', displayName: 'Alice' }
    })

    await disconnectPlane()
    expect((await getPlaneStatus()).connected).toBe(false)
  })
})
