import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

process.env.MIRACLE_DATA = mkdtempSync(join(tmpdir(), 'mir-settings-'))

const { settings, SettingError } = await import('../server/core/settings.ts')
const { scroll } = await import('../server/core/scroll.ts')
const { versionInfo, version } = await import('../server/core/version.ts')
const owner = { kind: 'you', id: 'ash', name: 'Ash', role: 'owner' } as const

test('a setting answers with its default until someone changes it', () => {
  settings.define({ key: 't.count', group: 'hub', label: 'Count', description: 'A number.', type: 'number', default: 3, min: 1, max: 9 })
  settings.define({ key: 't.mode', group: 'zz-plugin', label: 'Mode', description: 'A choice.', type: 'select', default: 'a', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] })
  assert.equal(settings.get('t.count'), 3)
  let heard: unknown
  settings.on('t.count', (v) => { heard = v })
  assert.equal(settings.set('t.count', '7', owner), 7)
  assert.equal(settings.get('t.count'), 7)
  assert.equal(heard, 7)
  assert.ok(scroll.query({ limit: 5 }).some((e: any) => e.type === 'settings.changed'))
})

test('a value the definition does not allow is refused', () => {
  assert.throws(() => settings.set('t.count', 12, owner), SettingError)
  assert.throws(() => settings.set('t.count', 'many', owner), SettingError)
  assert.throws(() => settings.set('t.mode', 'c', owner), SettingError)
  assert.throws(() => settings.set('t.nope', 1, owner), SettingError)
  assert.equal(settings.get('t.count'), 7)
})

test('reset returns to the default, and groups list core sections before plugins', () => {
  assert.equal(settings.reset('t.count', owner), 3)
  const groups = settings.groups()
  assert.deepEqual(groups.map((g) => g.id), ['hub', 'zz-plugin'])
  assert.equal(groups[0].settings[0].changed, false)
  settings.undefinePrefix('t.mode')
  assert.deepEqual(settings.groups().map((g) => g.id), ['hub'])
})

test('the version counts commits and carries the changelog', () => {
  assert.match(version, /^\d+\.\d+\.\d+$/)
  const v = versionInfo()
  assert.equal(v.version, version)
  assert.match(v.changelog, /Changelog/)
})
