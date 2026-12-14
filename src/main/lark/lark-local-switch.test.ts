import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { larkLocalOverride } from './lark-local-switch'
import { larkConnectorOn } from './lark-switch'

describe('lark-local-switch', () => {
  const savedLocal = process.env.ORCA_LARK_CONNECTOR
  const savedTest = process.env.ORCA_TEST_LARK_CONNECTOR

  afterEach(() => {
    if (savedLocal !== undefined) {
      process.env.ORCA_LARK_CONNECTOR = savedLocal
    } else {
      delete process.env.ORCA_LARK_CONNECTOR
    }
    if (savedTest !== undefined) {
      process.env.ORCA_TEST_LARK_CONNECTOR = savedTest
    } else {
      delete process.env.ORCA_TEST_LARK_CONNECTOR
    }
  })

  it('honors explicit ORCA_LARK_CONNECTOR overrides regardless of VITEST', () => {
    expect(larkLocalOverride({ ORCA_LARK_CONNECTOR: '1', VITEST: 'true' })).toBe(true)
    expect(larkLocalOverride({ ORCA_LARK_CONNECTOR: ' true ', VITEST: 'true' })).toBe(true)
    expect(larkLocalOverride({ ORCA_LARK_CONNECTOR: '0' })).toBe(false)
    expect(larkLocalOverride({ ORCA_LARK_CONNECTOR: ' FALSE ' })).toBe(false)
  })

  it('defers to upstream switch under VITEST and defaults ON in real runtime', () => {
    expect(larkLocalOverride({ VITEST: 'true' })).toBeNull()
    expect(larkLocalOverride({})).toBe(true)
  })

  it('enables larkConnectorOn in packaged runtime via ORCA_LARK_CONNECTOR=1 and disables via 0', () => {
    const slot = Symbol.for('orca.host.appEnvironment')
    const before = Object.getOwnPropertyDescriptor(globalThis, slot)
    setAppEnvironment({
      getPath: () => tmpdir(),
      getAppPath: () => tmpdir(),
      getVersion: () => '0.0.0',
      isPackaged: () => true,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    try {
      process.env.ORCA_LARK_CONNECTOR = '1'
      expect(larkConnectorOn()).toBe(true)

      process.env.ORCA_TEST_LARK_CONNECTOR = '1'
      process.env.ORCA_LARK_CONNECTOR = '0'
      expect(larkConnectorOn()).toBe(false)
    } finally {
      Object.defineProperty(
        globalThis,
        slot,
        before ?? { value: undefined, writable: true, configurable: true }
      )
    }
  })
})
