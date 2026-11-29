import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { getProviderRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import type { PlaneConnectionStatus } from '../../../../../shared/plane/plane-types'
import type { PlaneSlice } from './plane-slice-contract'

const EMPTY_PLANE_STATUS: PlaneConnectionStatus = {
  connected: false,
  viewer: null,
  sites: [],
  activeSiteId: null,
  selectedSiteId: null
}

let inFlightStatusCheck: { contextKey: string; promise: Promise<void> } | null = null

export const createPlaneSlice: StateCreator<AppState, [], [], PlaneSlice> = (set, get) => ({
  planeStatus: EMPTY_PLANE_STATUS,
  planeStatusChecked: false,
  planeStatusContextKey: null,

  checkPlaneConnection: async (force = false) => {
    const contextKey = getProviderRuntimeContextKey(get().settings)
    if (!force && get().planeStatusChecked && get().planeStatusContextKey === contextKey) {
      return
    }
    if (!force && inFlightStatusCheck?.contextKey === contextKey) {
      return inFlightStatusCheck.promise
    }
    const promise = (async () => {
      try {
        const status = await window.api.plane.status()
        if (getProviderRuntimeContextKey(get().settings) !== contextKey) {
          return
        }
        set({
          planeStatus: status,
          planeStatusChecked: true,
          planeStatusContextKey: contextKey
        })
      } catch {
        if (getProviderRuntimeContextKey(get().settings) !== contextKey) {
          return
        }
        set({
          planeStatus: EMPTY_PLANE_STATUS,
          planeStatusChecked: true,
          planeStatusContextKey: contextKey
        })
      }
    })().finally(() => {
      if (inFlightStatusCheck?.promise === promise) {
        inFlightStatusCheck = null
      }
    })
    inFlightStatusCheck = { contextKey, promise }
    return promise
  },

  connectPlane: async (args) => {
    const result = await window.api.plane.connect(args)
    if (result.ok) {
      await get().checkPlaneConnection(true)
    }
    return result
  },

  disconnectPlane: async (siteId) => {
    await window.api.plane.disconnect(siteId ? { siteId } : undefined)
    await get().checkPlaneConnection(true)
  },

  selectPlaneSite: async (siteId) => {
    const contextKey = getProviderRuntimeContextKey(get().settings)
    const status = await window.api.plane.selectSite({ siteId })
    if (getProviderRuntimeContextKey(get().settings) !== contextKey) {
      return
    }
    set({
      planeStatus: status,
      planeStatusChecked: true,
      planeStatusContextKey: contextKey
    })
  },

  testPlaneConnection: (siteId) => window.api.plane.testConnection(siteId ? { siteId } : undefined),

  listPlaneProjects: (siteId) => window.api.plane.listProjects(siteId ? { siteId } : undefined),

  listPlaneStates: (projectIdOrKey, siteId) =>
    window.api.plane.listStates({ projectIdOrKey, ...(siteId ? { siteId } : {}) }),

  listPlaneIssues: (args) => window.api.plane.listIssues(args),

  getPlaneIssue: (keyOrUrl, siteId) =>
    window.api.plane.getIssue({ keyOrUrl, ...(siteId ? { siteId } : {}) }),

  getPlaneIssueComments: (keyOrUrl, siteId) =>
    window.api.plane.issueComments({ keyOrUrl, ...(siteId ? { siteId } : {}) }),

  createPlaneIssue: (args) => window.api.plane.createIssue(args),

  updatePlaneIssue: (keyOrUrl, updates, siteId) =>
    window.api.plane.updateIssue({ keyOrUrl, updates, ...(siteId ? { siteId } : {}) }),

  addPlaneIssueComment: (keyOrUrl, body, siteId) =>
    window.api.plane.addIssueComment({ keyOrUrl, body, ...(siteId ? { siteId } : {}) })
})
