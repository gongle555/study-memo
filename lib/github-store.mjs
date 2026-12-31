import {freshState, validateState} from './study-core.mjs'
import {mergeStates} from './sync-merge.mjs'
import {STATE_SCHEMA_VERSION} from './version.mjs'

export const API_BASE = 'https://api.github.com'
export const STATE = 'state/memo_sync.json'
export const BANK = 'data/knowledge_base.json'
export const isFormulaImage = path => typeof path === 'string' && /^data\/formula_slices\/[\w-]+\.png$/.test(path)
const RAW = 'application/vnd.github.raw+json'
const OBJECT = 'application/vnd.github.object+json'
const deviceName = value => typeof value === 'string' && /^[\w.-]{1,64}$/.test(value)

export function checkConfig({repo, branch = 'main', token}) {
  repo = repo?.trim()
  branch = branch.trim() || 'main'
  token = token?.trim()
  if (!repo || !/^[a-zA-Z0-9-]+\/[\w.-]+$/.test(repo) || ['.', '..'].includes(repo.split('/')[1]))
    throw Error('私有仓库请填写 owner/repo')
  if (/[\s\x00-\x1f\x7f~^:?*\[\\]|\.\.|@\{|\/\/|^[-/]|[/.]$/.test(branch)) throw Error('请检查分支名')
  if (!token || !/^[!-~]+$/.test(token)) throw Error('请填写 Token')
  return {repo, branch, token}
}

export function unwrapState(data, owners, envelope = false) {
  if (envelope || (data && Object.hasOwn(data, 'schemaVersion'))) {
    if (data?.schemaVersion !== STATE_SCHEMA_VERSION || Object.keys(data).length !== 5 || !deviceName(data.lastDevice) ||
        !Number.isSafeInteger(data.rev) || data.rev < 0 || typeof data.updatedAt !== 'string' ||
        !/T.*(Z|[+-]\d\d:\d\d)$/.test(data.updatedAt) || !Number.isFinite(Date.parse(data.updatedAt)))
      throw Error('云端存档格式错误，已停止同步')
    data = data.state
  }
  return validateState(data, owners)
}

function encode(data) {
  const bytes = new TextEncoder().encode(JSON.stringify(data))
  const chunks = []
  for (let i = 0; i < bytes.length; i += 0x8000)
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)))
  return btoa(chunks.join(''))
}
function decode(content) {
  const bytes = Uint8Array.from(atob(content), c => c.charCodeAt(0))
  return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes))
}

// JSON object order has no meaning. Marks are sets but batch ordering is visible.
function equivalent(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && equivalent(a[k], b[k]))
}
function sameMarks(a, b) {
  const ids = new Set(a)
  return ids.size === b.length && b.every(id => ids.has(id))
}
export function same(a, b) {
  const {stars, done, ...rest} = a
  const {stars: otherStars, done: otherDone, ...other} = b
  return equivalent(rest, other) && sameMarks(stars, otherStars) &&
    Object.keys(done).every(k => sameMarks(done[k], otherDone[k]))
}

export class GitHubStore {
  constructor(config, {apiBase = config.apiBase ?? API_BASE, signal} = {}) {
    const {repo, branch, token} = checkConfig(config)
    const api = new URL(apiBase)
    if (apiBase.replace(/\/$/, '') !== API_BASE && (!['http:', 'https:'].includes(api.protocol) ||
        !['127.0.0.1', 'localhost', '[::1]'].includes(api.hostname) || api.username || api.password ||
        api.search || api.hash)) throw Error('仅允许 GitHub API 或本机回环测试服务')
    this.root = apiBase.replace(/\/$/, '') + '/repos/' + repo
    this.branch = branch
    this.ref = '?ref=' + encodeURIComponent(branch)
    this.signal = signal
    this.token = token
  }
  async request(suffix = '', {body, accept = 'application/vnd.github+json', etag, type = 'json'} = {}) {
    const controller = new AbortController()
    const stop = () => controller.abort()
    if (this.signal?.aborted) throw Error('当前会话已结束')
    this.signal?.addEventListener('abort', stop, {once: true})
    const timer = setTimeout(stop, accept === RAW ? 120000 : 30000)
    try {
      const headers = {Authorization: 'Bearer ' + this.token, 'X-GitHub-Api-Version': '2022-11-28', Accept: accept}
      if (etag) headers['If-None-Match'] = etag
      if (body) headers['Content-Type'] = 'application/json'
      const res = await fetch(this.root + suffix, {method: body ? 'PUT' : 'GET', headers,
        signal: controller.signal, credentials: 'omit', redirect: 'error', cache: 'no-store',
        referrerPolicy: 'no-referrer', body: body ? JSON.stringify(body) : undefined})
      if (etag && res.status === 304) return null
      if (!res.ok) {
        const msg = ({401: 'Token 无效或已过期', 403: '请检查权限与 GitHub 请求限额',
          404: '未找到仓库、分支或文件，请检查名称与 Token 权限', 409: '仓库版本冲突',
          422: '写入冲突或分支配置错误'})[res.status] ?? 'GitHub 请求失败'
        throw Object.assign(Error(msg + ' (HTTP ' + res.status + ')'), {status: res.status})
      }
      if (type === 'blob') return {blob: await res.blob(), etag: res.headers.get('ETag')}
      return await res.json()
    } finally {
      clearTimeout(timer)
      this.signal?.removeEventListener('abort', stop)
    }
  }
  async guard() {
    if ((await this.request())?.private !== true)
      throw Error('拒绝同步至公开仓库或未确认私有的仓库，请选择 Private 仓库')
  }
  asset(path, etag) {
    if (path !== BANK && !isFormulaImage(path)) throw Error('无效的资源路径')
    return this.request('/contents/' + path + this.ref, {accept: RAW, type: 'blob', etag})
  }
  async read(owners, {forMerge = false} = {}) {
    const path = '/contents/' + STATE + this.ref
    let info
    try { info = await this.request(path, {accept: OBJECT}) }
    catch (err) {
      if (err.status === 404) return {rev: 0, sha: null, state: freshState(), updatedAt: null}
      throw err
    }
    if (typeof info?.sha !== 'string' || !info.sha) throw Error('无法确定云端文件 sha')
    const data = info.encoding === 'base64' && info.content ? decode(info.content) :
      await this.request(path, {accept: RAW})
    const state = unwrapState(data, owners, true)
    const result = {...data, state, sha: info.sha}
    if (forMerge && state !== data.state) result.original = data.state
    return result
  }
  async test(owners) {
    await this.guard()
    const meta = await this.request('/contents/' + BANK + this.ref, {accept: OBJECT})
    if (meta?.type !== 'file' || !meta.sha || !meta.size) throw Error('题库文件缺失或为空')
    return this.read(owners)
  }
  async exchange({local, base, rev, device}, owners) {
    if (!Number.isSafeInteger(rev) || rev < 0 || !deviceName(device)) throw Error('同步基线无效')
    await this.guard()
    for (let attempt = 0; attempt < 8; attempt++) {
      const {original, ...remote} = await this.read(owners, {forMerge: true})
      const ancestor = remote.rev && remote.rev >= rev ? base : null
      const state = mergeStates(local, original ?? remote.state, ancestor, owners, {desktop: false})
      // A lost PUT response can cause a repeat of the same device's snapshot.
      const replay = remote.rev > rev && remote.lastDevice === device && same(local, remote.state)
      if (replay || same(state, remote.state)) return remote
      if (remote.rev === Number.MAX_SAFE_INTEGER) throw Error('同步版本超出范围')
      const data = {schemaVersion: STATE_SCHEMA_VERSION, rev: remote.rev + 1, updatedAt: new Date().toISOString(),
        lastDevice: device, state}
      const body = {message: 'Study memo r' + data.rev, branch: this.branch, content: encode(data)}
      if (remote.sha !== null) body.sha = remote.sha
      await this.guard()
      try {
        const result = await this.request('/contents/' + STATE, {body})
        return {...data, sha: result.content.sha}
      } catch (err) {
        // Always retry from the original local snapshot and its original base.
        if (![409, 422].includes(err.status) || attempt === 7) throw err
      }
    }
  }
}
