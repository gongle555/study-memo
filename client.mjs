import {StudyEngine, validateState} from './lib/study-core.mjs'
import {occlusionsFor} from './lib/occlusions.mjs'
import {mergeStates} from './lib/sync-merge.mjs'
import {BANK, isFormulaImage, same, unwrapState} from './lib/github-store.mjs'

const scope = globalThis.location ? new URL('./', location.href).pathname : '/'
const prefix = 'study-memo.gh.' + scope + '|'
export const LOGIN_KEY = prefix + 'login'
export const CACHE_KEY = prefix + 'state|'
const assets = prefix + 'assets|'
export const target = c => encodeURIComponent(JSON.stringify([c.repo.toLowerCase(), c.branch]))
const assetKey = path => new URL('./_offline/' + path, location.href).href

export function formulaViews(card) {
  const boxes = occlusionsFor(card)
  return [
    {title: boxes.length ? '原图挖空自测' : '原表切片', path: card.slice, boxes},
    {title: '整页原表', path: card.full},
    ...(card.extra_views ?? []).map(v => ({title: v.label, path: v.path})),
    {title: '纯文字对照', text: [card.point, card.answer, card.note].filter(v => v && v !== '/').join('\n\n')}
  ]
}

// Session progress is transient. A rerender or a sync must not reset the current card.
export class FocusDeck {
  constructor() {
    this.seen = new Set()
    this.current = null
    this.queue = []
  }
  show(cards) {
    this.queue = cards.filter(c => !this.seen.has(c.id))
    this.current = this.queue.find(c => c.id === this.current?.id) ?? this.queue[0]
    return this.current
  }
  skip() {
    this.move(1)
  }
  prev() {
    this.move(-1)
  }
  move(delta) {
    const n = this.queue.length
    if (n) this.current = this.queue[(this.queue.indexOf(this.current) + delta + n) % n]
  }
  restore(card) {
    this.seen.delete(card.id)
    this.current = card
  }
  finish(id) {
    if (this.current?.id !== id) return
    this.seen.add(id)
    this.skip()
  }
}

export function formulaPaths(cards) {
  return [...new Set(cards.flatMap(c => [c.slice, c.full, ...(c.extra_views ?? []).map(v => v.path)])
    .filter(isFormulaImage))]
}

export async function forget() {
  localStorage.removeItem(LOGIN_KEY)
  for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) localStorage.removeItem(key)
  if ('caches' in globalThis) {
    for (const name of await caches.keys()) if (name.startsWith(assets)) await caches.delete(name)
  }
}

// Keep only a synthetic, same-site cache key, file version and bytes. Never cache an API request.
export class PrivateAssets {
  constructor(store, config, notify) {
    this.store = store
    this.name = assets + target(config)
    this.notify = notify
    this.checked = new Set()
  }
  async cachedFormulas(paths) {
    if (this.store.signal?.aborted) throw Error('当前会话已结束')
    if (!globalThis.caches) throw Error('浏览器不支持离线缓存')
    const cache = await caches.open(this.name)
    const keys = new Set((await cache.keys()).map(req => req.url))
    return paths.filter(path => keys.has(assetKey(path))).length
  }
  async cacheFormulas(paths, progress, paused) {
    const stopped = () => this.store.signal?.aborted || paused()
    if (stopped()) return
    const cache = await caches.open(this.name)
    let count = await this.cachedFormulas(paths)
    progress(count)
    if (count === paths.length || stopped()) return
    if (!navigator.onLine) throw Error('设备离线')
    await this.store.guard()
    for (const path of paths) {
      if (stopped()) return
      const key = assetKey(path)
      // A bulk download must not revalidate existing PNGs, even on a new visit.
      if (await cache.match(key)) continue
      if (stopped()) return
      if (!navigator.onLine) throw Error('设备离线')
      await this.load(path, cache, key)
      if (this.store.signal?.aborted) return
      if (!await cache.match(key)) throw Error('未能保存原图，请检查本机存储空间')
      this.checked.add(path)
      progress(++count)
    }
  }
  async read(path) {
    const key = assetKey(path)
    let cache, hit
    try {
      if (!this.store.signal?.aborted) cache = await caches.open(this.name)
      hit = await cache?.match(key)
    } catch { this.notify('无法使用离线缓存，请检查浏览器存储权限。') }
    if (hit) {
      // Show cached bytes immediately. A weak or strong GitHub ETag is the raw representation version.
      if (navigator.onLine && !this.checked.has(path)) {
        this.checked.add(path)
        this.load(path, cache, key, hit.headers.get('ETag')).then(value => {
          if (value && path === BANK) this.notify('题库已更新，刷新后使用新版。')
        }).catch(() => {})
      }
      return path === BANK ? hit.json() : hit.blob()
    }
    if (!navigator.onLine) throw Error('此文件尚未缓存，请联网后打开')
    const value = await this.load(path, cache, key)
    this.checked.add(path)
    return value
  }
  async load(path, cache, key, version) {
    // Check visibility before the first private asset on a new visit.
    if (path === BANK) await this.store.guard()
    const raw = await this.store.asset(path, version)
    if (!raw) return null
    const {blob, etag} = raw
    const value = path === BANK ? JSON.parse(await blob.text()) : blob.slice(0, blob.size, 'image/png')
    if (path === BANK && !['words', 'questions', 'formulas'].every(k => Array.isArray(value[k])))
      throw Error('请检查私有仓库内的题库')
    if (cache && !this.store.signal?.aborted) {
      const headers = {'Content-Type': path === BANK ? 'application/json' : 'image/png'}
      if (etag) headers.ETag = etag
      try { await cache.put(key, new Response(blob, {headers})) }
      catch { this.notify('离线缓存不足，部分资源需联网查看。') }
    }
    return value
  }
}

// The local snapshot and its base are saved together, including during network failure.
export class Replica {
  constructor(bank, storage, store, key = CACHE_KEY) {
    this.engine = new StudyEngine(bank)
    this.storage = storage
    this.store = store
    this.key = key
    this.rev = 0
    this.base = null
    this.dirty = false
    this.device = 'web-' + crypto.randomUUID().slice(0, 12)
    const raw = storage.getItem(key)
    if (raw) {
      const snapshot = JSON.parse(raw)
      this.validate(snapshot)
      this.engine.replaceState(snapshot.state)
      this.rev = snapshot.rev
      this.base = snapshot.base
      this.device = snapshot.device
      this.dirty = snapshot.dirty
    }
  }
  validate(s) {
    if (!Number.isSafeInteger(s.rev) || s.rev < 0 || typeof s.dirty !== 'boolean' ||
        !/^[\w.-]{1,64}$/.test(s.device)) throw Error('本地缓存格式错误')
    s.state = validateState(s.state, this.engine.owners)
    if (s.base !== null) s.base = validateState(s.base, this.engine.owners)
  }
  save(dirty = true) {
    if (this.store.signal?.aborted || (this.store.signal && !this.storage.getItem(LOGIN_KEY))) return
    this.dirty = dirty
    this.storage.setItem(this.key, JSON.stringify({state: this.engine.state, rev: this.rev,
      base: this.base, dirty, device: this.device}))
  }
  incorporate(raw) {
    const other = JSON.parse(raw)
    this.validate(other)
    if (other.rev < this.rev && !other.dirty) return
    if (!this.dirty) {
      this.engine.replaceState(other.state)
      this.base = other.base
      this.rev = other.rev
      this.dirty = other.dirty
    } else {
      this.engine.replaceState(mergeStates(this.engine.state, other.state,
        this.rev === other.rev ? this.base : null, this.engine.owners, {desktop: false}))
    }
  }
  restore(imported) {
    const merged = mergeStates(this.engine.state, unwrapState(imported, this.engine.owners), null, this.engine.owners)
    this.engine.replaceState(merged)
    this.base = null
    this.rev = 0
    this.save()
  }
  async exchange() {
    const sent = structuredClone(this.engine.state)
    const owners = this.engine.owners
    const base = this.base, rev = this.rev
    const reply = await this.store.exchange({local: sent, base, rev, device: this.device}, owners)
    if (this.store.signal?.aborted) return false
    if (!Number.isSafeInteger(reply.rev) || reply.rev < 0) throw Error('无效的同步版本')
    const server = validateState(reply.state, owners)
    const current = this.engine.state
    // The server already includes sent. Only replay taps made in flight.
    const merged = same(sent, current) ? server :
      mergeStates(current, server, sent, owners, {desktop: false})
    const pending = !same(merged, server)
    this.engine.replaceState(pending ? merged : server)
    this.rev = reply.rev
    this.base = structuredClone(server)
    this.save(pending)
    return !same(current, merged)
  }
}
