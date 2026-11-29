import type { HandlerGroup } from '../dispatch/handler-group-manifest'

export const PLANE_HANDLER_GROUP: HandlerGroup = {
  name: 'plane',
  keys: [
    'plane connection',
    'plane connection add',
    'plane connection remove',
    'plane connection test',
    'plane connection select',
    'plane projects',
    'plane list',
    'plane issue',
    'plane create',
    'plane status list',
    'plane status set',
    'plane comment list',
    'plane comment add'
  ],
  load: async () => (await import('./plane.js')).PLANE_HANDLERS
}
