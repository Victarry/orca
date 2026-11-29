import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { PlaneConnectionStatus } from '../../../../../shared/plane/plane-types'
import type { PlaneSlice } from './plane-slice-contract'

const EMPTY_PLANE_STATUS: PlaneConnectionStatus = {
  connected: false,
  viewer: null,
  sites: [],
  activeSiteId: null,
  selectedSiteId: null
}

let inFlightStatusCheck: Promise<void> | null = null

export const createPlaneSlice: StateCreator<AppState, [], [], PlaneSlice> = (set, get) => ({
  planeStatus: EMPTY_PLANE_STATUS,
  planeStatusChecked: false,

  checkPlaneConnection: async (force = false) => {
    if (!force && get().planeStatusChecked) {
      return
    }
    if (!force && inFlightStatusCheck) {
      return inFlightStatusCheck
    }
    const promise = (async () => {
      try {
        const status = await window.api.plane.status()
        set({ planeStatus: status, planeStatusChecked: true })
      } catch {
        set({ planeStatus: EMPTY_PLANE_STATUS, planeStatusChecked: true })
      }
    })().finally(() => {
      if (inFlightStatusCheck === promise) {
        inFlightStatusCheck = null
      }
    })
    inFlightStatusCheck = promise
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
    const status = await window.api.plane.selectSite({ siteId })
    set({ planeStatus: status, planeStatusChecked: true })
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
