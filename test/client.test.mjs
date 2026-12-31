import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')

test('web client registers a localized settings section and disposes dictionaries', () => {
  let plugin
  const React = { createElement() {} }
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load({ id, factory }) {
      assert.equal(id, 'dsh-keep-awake')
      plugin = factory(name => { assert.equal(name, 'react'); return React })
    } } }, console,
  })
  const dictionaries = new Map()
  const effects = []
  let language = 'zh'
  let section
  const slots = {
    inject(key, callback) { assert.equal(key, 'settings.section'); effects.push(callback()) },
    register(options, component) {
      section = { options, component }
      return () => { section = undefined }
    },
  }
  const locale = {
    register(ns, lang, dict) {
      assert.equal(ns, 'keep-awake')
      dictionaries.set(lang, dict)
      return () => dictionaries.delete(lang)
    },
    bind: () => key => dictionaries.get(language)[key],
  }
  plugin.apply({ get: name => ({ slots, locale })[name], effect: callback => effects.push(callback()) })
  assert.equal(section.options.id, 'keep-awake')
  assert.equal(section.options.label(), '防休眠')
  language = 'en'
  assert.equal(section.options.label(), 'Keep Awake')
  assert.equal(typeof section.component, 'function')
  for (const dispose of effects.reverse()) dispose()
  assert.equal(section, undefined)
  assert.equal(dictionaries.size, 0)
})

test('web client registers with Chinese fallback when locale is absent', () => {
  let plugin
  let section
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load: ({ factory }) => { plugin = factory(() => ({ createElement() {} })) } } }, console,
  })
  const slots = {
    inject: (_, callback) => callback(),
    register: options => { section = options; return () => {} },
  }
  plugin.apply({ get: name => name === 'slots' ? slots : undefined })
  assert.equal(section.label(), '防休眠')
})
