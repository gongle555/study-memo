// Shared by the browser and Node tests.
import {STATE_SCHEMA_VERSION} from './version.mjs'
import {occlusionsFor} from './occlusions.mjs'

export const MODULES = ['words', 'questions', 'formulas']
export const PAIRS = [['words', 'questions'], ['formulas', 'questions'], ['words', 'formulas']]
const SECONDS = {words: 50, questions: 30, formulas: 90}
const REVIEW_INTERVALS = [1, 3, 7]
export const LEAVE_LIMIT = 2
const EXTRA_PREFS = {auto_star_on_forgot: true, review_words: false, daily_review_cap: 12,
  bar_edge: 'top', bar_interval_min: 0}
const REVIEW_MODULES = new Set(['常用百化分', '百分数与分数拆分', '分数比较'])
const ROUND_COMPLETE = '本模块本轮已学完，可前往进度页开启下一轮'
const byModule = fn => Object.fromEntries(MODULES.map(k => [k, fn(k)]))
const own = (obj, key) => Object.hasOwn(obj, key)
const record = obj => obj !== null && typeof obj === 'object' && !Array.isArray(obj)
function fields(obj, names) {
  return record(obj) && Object.keys(obj).length === names.length && names.every(k => own(obj, k))
}
function check(ok, message = '存档格式错误') {
  if (!ok) throw new Error(message)
}
export function freshState() {
  return {version: STATE_SCHEMA_VERSION, anchor: null, days: {}, quotas: {words: 15, questions: 20, formulas: 6},
    prefs: {theme: 'paper', mode: 'normal', opacity: 100, compact: false, mask: true, position: null, ...EXTRA_PREFS},
    leaves: {balance: 1, grant_week: null, used_days: []}, reviewed_today: null,
    stars: [], notes: {}, reviews: {}, activity: {}, rounds: byModule(() => 1), done: byModule(() => [])}
}
export function ownersFor(bank) {
  const owners = new Map()
  owners.reviewFormulas = new Set()
  for (const k of MODULES) for (const {id, module} of bank[k]) {
    check(typeof id === 'string' && !owners.has(id), '题库 ID 重复或无效')
    owners.set(id, k)
    if (k === 'formulas' && REVIEW_MODULES.has(module)) owners.reviewFormulas.add(id)
  }
  return owners
}
const owner = (owners, id) => owners instanceof Map ? owners.get(id) : own(owners, id) && owners[id]
function reviewable(owners, id, reviewWords = false) {
  const kind = owner(owners, id)
  return kind === 'questions' || (kind === 'words' && reviewWords) ||
    (kind === 'formulas' && owners.reviewFormulas?.has(id))
}

const china = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
})
export const today = (instant = new Date()) => china.format(instant)
const DAY = 86400000
function serial(key) {
  check(typeof key === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(key) && !key.startsWith('0000'), '无效日期')
  const ms = Date.parse(key + 'T00:00:00Z')
  check(Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === key, '无效日期')
  return ms / DAY + 719162 // 0001-01-01, Monday
}
export const weekday = key => serial(key) % 7
export function shiftDay(key, delta) {
  const value = new Date((serial(key) + delta - 719162) * DAY).toISOString().slice(0, 10)
  serial(value)
  return value
}
export function weekdayIndex(key) {
  return Math.floor(serial(key) / 7) * 5 + Math.min(5, weekday(key))
}
export const weekKeys = key => Array.from({length: 5}, (_, i) => shiftDay(key, i - weekday(key)))
export function grantLeaves(leaves, day) {
  const monday = shiftDay(day, -weekday(day))
  const previous = leaves.grant_week
  if (previous && previous >= monday) return leaves
  const weeks = previous ? (serial(monday) - serial(previous)) / 7 : 0
  return {...leaves, balance: Math.min(LEAVE_LIMIT, leaves.balance + weeks), grant_week: monday}
}
export const pairIndex = pair => PAIRS.findIndex(p => Array.isArray(pair) && pair.length === 2 &&
  pair[0] === p[0] && pair[1] === p[1])

function checkQuotas(quotas) {
  check(fields(quotas, MODULES) && Object.values(quotas).every(n =>
    Number.isInteger(n) && n >= 1 && n <= 40), '每次学习数量应为 1～40')
}

function legacyActivity(s) {
  const done = byModule(k => new Set(s.done[k])), seen = new Set(), counts = {}
  // Credit a repeated card only in its last batch of that round.
  for (const day of Object.keys(s.days).sort().reverse()) {
    const before = seen.size
    for (const [k, batch] of Object.entries(s.days[day].batches)) {
      for (const id of batch.ids) {
        if (batch.round < s.rounds[k] || done[k].has(id)) seen.add(batch.round + '/' + id)
      }
    }
    if (seen.size > before) counts[day] = seen.size - before
  }
  return counts
}

function normalizeNote(text) {
  check(typeof text === 'string', '个人口诀 / 备注必须是字符串')
  text = text.trim()
  check([...text].length <= 200, '个人口诀 / 备注不能超过 200 字')
  return text
}

export function validateState(s, owners) {
  const ids = (list, module) => {
    check(Array.isArray(list) && new Set(list).size === list.length && list.every(id => {
      if (typeof id !== 'string') return false
      const k = owner(owners, id)
      return MODULES.includes(k) && (!module || k === module)
    }), '无效的卡片列表')
  }
  const round = n => check(Number.isSafeInteger(n) && n >= 1, '无效的轮数')
  const original = freshState()
  check(record(s))
  const backfill = !own(s, 'activity')
  if (backfill || !own(s, 'notes') || !own(s, 'reviews') || !own(s, 'leaves') || !own(s, 'reviewed_today'))
    s = {notes: {}, reviews: {}, activity: {}, leaves: original.leaves, reviewed_today: null, ...s}
  check(fields(s, Object.keys(original)) && s.version === STATE_SCHEMA_VERSION && record(s.days))
  check(s.anchor === null ? !Object.keys(s.days).length : weekday(s.anchor) < 5, '无效的日期基准')
  check(record(s.prefs), '无效的显示设置')
  if (Object.keys(EXTRA_PREFS).some(k => !own(s.prefs, k))) s = {...s, prefs: {...EXTRA_PREFS, ...s.prefs}}
  const p = s.prefs
  check(fields(p, Object.keys(original.prefs)) && ['paper', 'dark'].includes(p.theme) &&
    ['normal', 'desktop', 'top'].includes(p.mode) && Number.isInteger(p.opacity) &&
    p.opacity >= 55 && p.opacity <= 100 && typeof p.mask === 'boolean' && typeof p.compact === 'boolean' &&
    typeof p.auto_star_on_forgot === 'boolean' && typeof p.review_words === 'boolean' &&
    ['top', 'bottom'].includes(p.bar_edge) &&
    Number.isInteger(p.daily_review_cap) && p.daily_review_cap >= 1 && p.daily_review_cap <= 50 &&
    Number.isInteger(p.bar_interval_min) && p.bar_interval_min >= 0 && p.bar_interval_min <= 60 &&
    (p.position === null || (Array.isArray(p.position) && p.position.length === 2 &&
      p.position.every(x => Number.isInteger(x) && Math.abs(x) < 100000))), '无效的显示设置')
  checkQuotas(s.quotas)
  check(fields(s.rounds, MODULES) && fields(s.done, MODULES))
  ids(s.stars)
  check(record(s.notes) && [Object.prototype, null].includes(Object.getPrototypeOf(s.notes)), '无效的个人备注列表')
  let notes = s.notes
  for (const [id, text] of Object.entries(s.notes)) {
    check(MODULES.includes(owner(owners, id)), '个人备注对应的卡片不存在')
    const value = normalizeNote(text)
    check(value, '个人备注不能为空')
    if (value !== text) {
      if (notes === s.notes) notes = {...s.notes}
      notes[id] = value
    }
  }
  if (notes !== s.notes) s = {...s, notes}
  for (const k of MODULES) {
    round(s.rounds[k])
    ids(s.done[k], k)
  }
  for (const [day, entry] of Object.entries(s.days)) {
    check(weekday(day) < 5 && fields(entry, ['pair', 'batches']) && pairIndex(entry.pair) >= 0 &&
      record(entry.batches) && entry.pair.every(k => own(entry.batches, k)), '无效的工作日记录')
    for (const [k, batch] of Object.entries(entry.batches)) {
      check(MODULES.includes(k) && fields(batch, ['round', 'ids']))
      round(batch.round)
      check(batch.round <= s.rounds[k], '无效的批次轮数')
      ids(batch.ids, k)
    }
  }
  if (backfill) s.activity = legacyActivity(s)
  const leaves = s.leaves
  check(fields(leaves, Object.keys(original.leaves)) && Number.isInteger(leaves.balance) &&
    leaves.balance >= 0 && leaves.balance <= LEAVE_LIMIT && Array.isArray(leaves.used_days), '无效的请假记录')
  check(leaves.grant_week === null || weekday(leaves.grant_week) === 0, '请假条发放日必须是周一')
  leaves.used_days.forEach(serial)
  const used = [...new Set(leaves.used_days)].sort()
  if (used.length !== leaves.used_days.length || used.some((d, i) => d !== leaves.used_days[i]))
    s = {...s, leaves: {...leaves, used_days: used}}
  const seen = s.reviewed_today
  if (seen !== null) {
    check(fields(seen, ['day', 'ids', 'rated']), '无效的当日复习记录')
    serial(seen.day)
    ids(seen.ids)
    ids(seen.rated)
    const rated = new Set(seen.rated)
    check(seen.ids.every(id => rated.has(id) && reviewable(owners, id, true)), '无效的当日复习卡')
  }
  check(record(s.reviews) && record(s.activity), '无效的复习或打卡记录')
  for (const [id, plan] of Object.entries(s.reviews)) {
    check(reviewable(owners, id, true) && fields(plan, ['stage', 'due', 'last']) &&
      [0, 1, 2].includes(plan.stage), '无效的间隔复习计划')
    serial(plan.due)
    serial(plan.last)
  }
  for (const [date, n] of Object.entries(s.activity)) {
    serial(date)
    check(Number.isSafeInteger(n) && n > 0, '无效的打卡数量')
  }
  return s
}

function schedule(s, id, day, stage = 0, short = false) {
  s.reviews[id] = {stage, due: shiftDay(day, short ? 1 : REVIEW_INTERVALS[stage]), last: day}
}
function leaveSummary(leaves, day) {
  return {balance: leaves.balance, max_balance: LEAVE_LIMIT, used_today: leaves.used_days.includes(day),
    used_days: [...leaves.used_days]}
}
function countActivity(s, day, delta = 1) {
  const count = (s.activity[day] ?? 0) + delta
  if (count > 0) s.activity[day] = count
  else delete s.activity[day]
}

export const searchKey = text => text.normalize('NFKC').toLowerCase().replace(/[\s/\u0085\u001c-\u001f]/gu, '')
  .replaceAll('ß', 'ss').replaceAll('ς', 'σ')
const searchable = value => typeof value === 'object' ? JSON.stringify(value).replaceAll('"', "'") : String(value)

export class StudyEngine {
  constructor(bank, state = freshState()) {
    this.owners = ownersFor(bank)
    this.checked = new Map()
    this.order = byModule(k => bank[k].map(item => item.id))
    this.items = new Map(MODULES.flatMap(k => bank[k].map(item => {
      if (k === 'formulas') {
        const boxes = occlusionsFor(item)
        if (boxes.length || own(item, 'occlusions')) item = {...item, occlusions: boxes}
      }
      return [item.id, item]
    })))
    this.replaceState(state)
  }
  replaceState(state) {
    this.state = structuredClone(validateState(state, this.owners))
  }
  edit(fn) {
    const s = structuredClone(this.state)
    const value = fn(s)
    this.state = validateState(s, this.owners)
    return value
  }
  settings() { return structuredClone({...this.state.prefs, quotas: this.state.quotas}) }
  configure({quotas, today: date, ...prefs}) {
    this.edit(s => {
      if (quotas != null) {
        Object.assign(s.quotas, quotas)
        checkQuotas(s.quotas)
        const day = date ?? today()
        const entry = weekday(day) < 5 && s.days[day]
        if (entry) for (const [k, batch] of Object.entries(entry.batches)) {
          const target = s.quotas[k]
          if (target !== this.state.quotas[k] && batch.round === s.rounds[k])
            batch.ids = this.resizedIds(k, batch.ids, target, day)
        }
      }
      Object.assign(s.prefs, prefs)
    })
    return this.settings()
  }
  pair(day) {
    const offset = this.state.anchor ? weekdayIndex(day) - weekdayIndex(this.state.anchor) : 0
    return [...PAIRS[(offset % 3 + 3) % 3]]
  }
  reviewable(id) { return reviewable(this.owners, id, this.state.prefs.review_words) }
  dueIds(day) {
    return new Set(Object.keys(this.state.reviews).filter(id =>
      this.state.reviews[id].due <= day && this.reviewable(id)))
  }
  reviewsOn(day) {
    return new Set(Object.keys(this.state.reviews).filter(id =>
      this.state.reviews[id].due === day && this.reviewable(id)))
  }
  refreshLeaves(day) {
    const leaves = grantLeaves(this.state.leaves, day)
    if (leaves !== this.state.leaves) this.state = {...this.state, leaves}
    return leaves
  }
  nextBatch(k, day, exclude = [], {wrap = false, limit = this.state.quotas[k]} = {}) {
    const done = new Set([...this.state.done[k], ...exclude]), ids = []
    for (const id of this.dueIds(day)) done.add(id)
    let order = this.order[k]
    if (wrap && exclude.length) {
      const start = order.indexOf(exclude.at(-1)) + 1
      order = order.slice(start).concat(order.slice(0, start))
    }
    for (const id of order) {
      if (!done.has(id)) ids.push(id)
      if (ids.length === limit) break
    }
    return {round: this.state.rounds[k], ids}
  }
  resizedIds(k, ids, target, day) {
    if (target > ids.length)
      return ids.concat(this.nextBatch(k, day, ids, {limit: target - ids.length}).ids)
    const done = new Set(this.state.done[k]), kept = []
    let remove = ids.length - target
    for (let i = ids.length - 1; i >= 0; i--) {
      if (remove && !done.has(ids[i])) remove--
      else kept.push(ids[i])
    }
    return kept.reverse()
  }
  cards(k, {round, ids}) {
    const archived = round < this.state.rounds[k]
    const done = new Set(this.state.done[k]), stars = new Set(this.state.stars)
    return ids.map(id => ({...structuredClone(this.items.get(id)), kind: k, done: archived || done.has(id),
      star: stars.has(id), user_note: own(this.state.notes, id) ? this.state.notes[id] : '', archived, round}))
  }
  reviewQueue(day) {
    serial(day)
    const due = this.dueIds(day), cap = this.state.prefs.daily_review_cap
    const seen = this.state.reviewed_today
    const spent = new Set(seen?.day === day ? seen.ids : [])
    const remaining = Math.max(0, cap - spent.size)
    const plans = this.state.reviews
    const ids = due.size && remaining ? [...this.items.keys()].filter(id => due.has(id) && !spent.has(id)) : []
    ids.sort((a, b) => plans[a].due === plans[b].due ? 0 : plans[a].due < plans[b].due ? -1 : 1)
    const visible = ids.slice(0, remaining)
    return {ids: visible, due_total: due.size, due_deferred: due.size - visible.length, due_cap: cap}
  }
  reviewCards(ids) {
    const byId = new Map()
    for (const k of MODULES) {
      const batch = ids.filter(id => this.owners.get(id) === k)
      if (!batch.length) continue
      for (const c of this.cards(k, {round: this.state.rounds[k], ids: batch})) {
        const {stage, due} = this.state.reviews[c.id]
        byId.set(c.id, {...c, review_stage: stage, review_days: REVIEW_INTERVALS[stage], due})
      }
    }
    return ids.map(id => byId.get(id))
  }
  getDueReviews(day = today()) {
    const {ids, due_total, due_deferred, due_cap} = this.reviewQueue(day)
    return {items: this.reviewCards(ids), total_due: due_total, deferred: due_deferred, cap: due_cap}
  }
  getTomorrowReviews(day = today()) {
    const tomorrow = shiftDay(day, 1), due = this.reviewsOn(tomorrow)
    const ids = [...this.items.keys()].filter(id => due.has(id))
    return {day: tomorrow, items: this.reviewCards(ids)}
  }
  view(date, mode, groups, extra = {}) {
    const modules = Object.keys(groups), cards = Object.values(groups).flat()
    const seconds = modules.reduce((n, k) => n + SECONDS[k] * groups[k].length, 0)
    if (['study', 'review', 'empty'].includes(mode)) {
      const {items, total_due, deferred, cap} = this.getDueReviews(date)
      Object.assign(extra, {due_reviews: items, due_total: total_due, due_deferred: deferred, due_cap: cap})
    }
    return {date, mode, modules, groups, count: cards.length, done: cards.filter(c => c.done).length,
      minutes: Math.ceil(seconds / 60), ...extra}
  }
  getDayView(day = today(), {schedule = true, focus = false} = {}) {
    if (weekday(day) >= 5) {
      if (schedule && (Object.keys(this.state.days).length || this.state.leaves.grant_week)) this.refreshLeaves(day)
      return this.getWeekReview(day, {focus})
    }
    const entry = this.state.days[day]
    if (!entry && schedule) return this.setDayPair(day, this.pair(day))
    if (!entry) return this.view(day, 'empty', {}, {suggested: this.pair(day), anchored: !!this.state.anchor})
    if (schedule) this.refreshLeaves(day)
    return this.view(day, 'study', Object.fromEntries(entry.pair.map(k => [k, this.cards(k, entry.batches[k])])))
  }
  setDayPair(day, pair) {
    check(weekday(day) < 5 && pairIndex(pair) >= 0, '仅工作日可选择两种不同模块')
    this.edit(s => {
      s.leaves = grantLeaves(s.leaves, day)
      s.anchor ??= day
      const entry = s.days[day] ??= {batches: {}}
      entry.pair = [...pair]
      for (const k of pair) entry.batches[k] ??= this.nextBatch(k, day)
    })
    return this.getDayView(day, {schedule: false})
  }
  appendMoreBatch(day, module = null) {
    if (module === '') module = null
    check(weekday(day) < 5 && (module === null || MODULES.includes(module)), '仅工作日可追加指定模块')
    if (!this.state.days[day]) this.getDayView(day)
    const entry = this.state.days[day], changes = {}
    let added = 0, message = ROUND_COMPLETE
    for (const k of module === null ? entry.pair : [module]) {
      const old = entry.batches[k]
      if (old && old.round !== this.state.rounds[k]) {
        message = '今日批次已归档，下次派题将从新一轮开始'
        continue
      }
      const batch = this.nextBatch(k, day, old?.ids)
      if (!batch.ids.length) {
        if (this.state.done[k].length < this.order[k].length) message = '本轮剩余未学卡片已在今日列表中'
        continue
      }
      added += batch.ids.length
      changes[k] = old ? {round: old.round, ids: old.ids.concat(batch.ids)} : batch
    }
    if (added) this.edit(s => Object.assign(s.days[day].batches, changes))
    return {...this.getDayView(day, {schedule: false}), added, message: added ? '' : message}
  }
  getExtraStudy(day, pair = null, idsByModule = null, {advance = false, previousQuotas = null} = {}) {
    pair ??= PAIRS[0]
    check(weekday(day) >= 5 && pairIndex(pair) >= 0, '仅周末可选择新卡组合')
    const pinned = idsByModule ?? {}, ids = {}, groups = {}
    let hasNew = false
    check(record(pinned), '无效的新卡列表')
    for (const k of pair) {
      const previous = own(pinned, k) ? pinned[k] : []
      check(Array.isArray(previous) && previous.every(id => this.owners.get(id) === k) &&
        new Set(previous).size === previous.length, '无效的新卡列表')
      if (advance || !own(pinned, k)) {
        ids[k] = this.nextBatch(k, day, previous, {wrap: true}).ids
        hasNew ||= ids[k].length > 0
        if (!ids[k].length && previous.length) ids[k] = this.nextBatch(k, day).ids
      } else if (previousQuotas && previousQuotas[k] !== this.state.quotas[k]) {
        ids[k] = this.resizedIds(k, previous, this.state.quotas[k], day)
      } else ids[k] = [...previous]
      groups[k] = this.cards(k, {round: this.state.rounds[k], ids: ids[k]})
    }
    let message = ''
    if (pair.every(k => this.state.done[k].length === this.order[k].length)) message = ROUND_COMPLETE
    else if (advance && !hasNew) message = '本轮剩余未学卡片已在当前列表中'
    return this.view(day, 'extra', groups, {ids, rounds: {...this.state.rounds}, quotas: {...this.state.quotas}, message})
  }
  getWeekReview(day, {focus = false} = {}) {
    const keys = weekKeys(day), unique = byModule(() => new Map()), groups = {}
    for (const key of keys) {
      for (const [k, batch] of Object.entries(this.state.days[key]?.batches ?? {})) {
        for (const c of this.cards(k, batch)) unique[k].set(c.id, c)
      }
    }
    for (const k of MODULES) if (unique[k].size) {
      groups[k] = [...unique[k].values()].filter(c => !focus || !c.done || c.star)
    }
    return this.view(day, 'review', groups, {start: keys[0], end: keys[4], focus})
  }
  getSample(day = today()) {
    const groups = {}
    for (const k of PAIRS[0]) groups[k] = this.cards(k, {round: this.state.rounds[k], ids: this.order[k].slice(0, 2)})
    return this.view(day, 'sample', groups)
  }
  selectMicroCards(day = today(), options = {}) {
    let limit = typeof options === 'number' ? options : options.limit ?? 3
    check(Number.isInteger(limit) && limit >= 0, '无效的微量学习张数')
    limit = Math.min(3, limit)
    serial(day)
    const log = this.state.reviewed_today
    const rated = log?.day === day ? log.rated : []
    const done = Math.min(limit, Math.max(rated.length, this.state.activity[day] ?? 0))
    let cards = []
    if (done < limit) {
      const view = this.getDayView(day)
      const excluded = this.dueIds(day)
      for (const id of rated) excluded.add(id)
      const length = c => [...(c.word || c.question || c.prompt || '')].length
      const shorter = (a, b) => length(a) - length(b)
      const pending = Object.values(view.groups).flat().filter(c => !c.done && !excluded.has(c.id))
      const due = view.due_reviews.sort((a, b) => a.due === b.due ? shorter(a, b) : a.due < b.due ? -1 : 1)
      cards = due.concat(pending.sort(shorter)).slice(0, limit - done)
    }
    return {ids: cards.map(c => c.id), cards, target: done + cards.length, done, completed: cards.length === 0}
  }
  useLeave(day = today()) {
    const leaves = grantLeaves(this.state.leaves, day)
    let status, message, deferred = 0
    if (leaves.used_days.includes(day)) {
      status = 'already_used'
      message = '今天已经请过假了'
    } else if (!leaves.balance) {
      status = 'empty'
      message = '请假条已用完，下周一补发'
    } else {
      status = 'used'
      message = '今天已请假，到期复习已顺延至明天'
    }
    if (status === 'used' || leaves !== this.state.leaves) this.edit(s => {
      s.leaves = structuredClone(leaves)
      if (status !== 'used') return
      s.leaves.balance--
      s.leaves.used_days.push(day)
      s.leaves.used_days.sort()
      const tomorrow = shiftDay(day, 1)
      for (const plan of Object.values(s.reviews)) if (plan.due <= day) {
        plan.due = tomorrow
        deferred++
      }
    })
    return {ok: status === 'used', status, message, deferred, balance: this.state.leaves.balance,
      leaves: leaveSummary(this.state.leaves, day)}
  }
  toggleItemDone(id, round = null, day = today()) {
    const k = this.owners.get(id)
    check(k, '未知卡片')
    check(round === null || round === this.state.rounds[k], '已归档的轮次不能改动')
    const mark = day + '/' + this.state.rounds[k]
    const value = this.edit(s => {
      const on = toggle(s.done[k], id)
      if (on) countActivity(s, day)
      else {
        if (this.checked.get(id) === mark) countActivity(s, day, -1)
        if (this.reviewable(id)) schedule(s, id, day)
      }
      return on
    })
    if (value) this.checked.set(id, mark)
    else this.checked.delete(id)
    return value
  }
  toggleItemStar(id, day = today()) {
    check(this.owners.has(id), '未知卡片')
    return this.edit(s => {
      const value = toggle(s.stars, id)
      if (value && this.reviewable(id) && !own(s.reviews, id)) schedule(s, id, day)
      return value
    })
  }
  setNote(id, text) {
    check(this.owners.has(id), '未知卡片')
    const value = normalizeNote(text)
    return this.edit(s => {
      if (value) s.notes = {...s.notes, [id]: value}
      else delete s.notes[id]
      return value
    })
  }
  recordReview(id, remembered, day = today()) {
    const plan = this.state.reviews[id]
    check(plan && plan.due <= day && typeof remembered === 'boolean', '请选择已到期的复习卡')
    this.rateCard(id, remembered ? 'know' : 'forgot', {today: day})
  }
  rateCard(id, rating, options = {}, round = null) {
    const day = typeof options === 'string' ? options : options.today ?? today()
    const earlyReview = options.earlyReview ?? false
    round = options.roundNumber ?? options.round_number ?? options.round ?? round
    const k = this.owners.get(id)
    check(k, '未知卡片')
    check(['know', 'familiar', 'forgot'].includes(rating), '无效的自评')
    check(round === null || round === this.state.rounds[k], '已归档的轮次不能改动')
    serial(day)
    this.edit(s => {
      const values = s.done[k], plan = s.reviews[id]
      const due = plan && plan.due <= day
      if (earlyReview) check(this.reviewable(id) && plan?.due === shiftDay(day, 1),
        '只能提前复习明天到期的可复习卡片')
      if (!s.reviewed_today || s.reviewed_today.day < day) s.reviewed_today = {day, ids: [], rated: []}
      const seen = s.reviewed_today
      if (seen.day === day) {
        if (!seen.rated.includes(id)) {
          seen.rated.push(id)
          seen.rated.sort()
        }
        if (due && this.reviewable(id) && !seen.ids.includes(id)) {
          seen.ids.push(id)
          seen.ids.sort()
        }
      }
      if (rating === 'know') {
        if (!values.includes(id)) values.push(id)
        if (due || earlyReview) {
          const stage = plan.stage + 1
          if (stage === REVIEW_INTERVALS.length) delete s.reviews[id]
          else schedule(s, id, day, stage)
        }
      } else if (rating === 'familiar') {
        if (plan || this.reviewable(id)) schedule(s, id, day, plan?.stage ?? 0, true)
      } else {
        if (values.includes(id)) values.splice(values.indexOf(id), 1)
        if (plan || this.reviewable(id)) schedule(s, id, day)
        if (s.prefs.auto_star_on_forgot && !s.stars.includes(id)) s.stars.push(id)
      }
      if (rating !== 'forgot') countActivity(s, day)
    })
    this.checked.delete(id)
    return {id, rating, done: this.state.done[k].includes(id), star: this.state.stars.includes(id),
      review: structuredClone(this.state.reviews[id] ?? null)}
  }
  startNextRound(k) {
    check(this.state.done[k]?.length === this.order[k]?.length && MODULES.includes(k), '本轮尚未完成')
    return this.edit(s => {
      s.done[k] = []
      return ++s.rounds[k]
    })
  }
  getProgressSummary(day = today()) {
    const leaves = this.refreshLeaves(day)
    const groups = byModule(k => {
      const done = new Set(this.state.done[k]), first = this.order[k].findIndex(id => !done.has(id))
      return {done: done.size, total: this.order[k].length, cursor: first < 0 ? done.size : first,
        round: this.state.rounds[k]}
    })
    const {activity, reviews} = this.state
    const active = Object.keys(activity).filter(d => d <= day)
    const protectedDays = new Set([...active, ...leaves.used_days.filter(d => d <= day)])
    let previous = -2, run = 0, longest = 0
    for (const key of [...protectedDays].sort()) {
      const ordinal = serial(key)
      run = ordinal === previous + 1 ? run + 1 : 1
      longest = Math.max(longest, run)
      previous = ordinal
    }
    const streak = {current_streak: serial(day) - previous <= 1 ? run : 0, longest_streak: longest,
      active_days: active.length, today_count: activity[day] ?? 0}
    const {due_total, due_deferred, due_cap} = this.reviewQueue(day)
    const review_summary = {due: due_total, scheduled: Object.keys(reviews).length,
      tomorrow: this.reviewsOn(shiftDay(day, 1)).size}
    const first = shiftDay(day, -weekday(day) - 15*7)
    const heatmap = Array.from({length: 112}, (_, i) => {
      const date = shiftDay(first, i)
      const count = date <= day ? (activity[date] ?? 0) : 0
      return {date, count, level: [1, 5, 15, 30].filter(n => count >= n).length}
    })
    return {groups, streak, review_summary, heatmap, done: MODULES.reduce((n, k) => n + groups[k].done, 0),
      total: this.items.size, stars: this.state.stars.length, leaves: leaveSummary(leaves, day),
      due_total, due_deferred, due_cap}
  }
  search(keyword = '', {starred = false, day = today()} = {}) {
    const query = searchKey(keyword), stars = new Set(this.state.stars), groups = {}
    if (query && !this.index) this.index = new Map(Array.from(this.items, ([id, item]) =>
      [id, searchKey(Object.values(item).map(searchable).join(' '))]))
    for (const k of MODULES) {
      const ids = this.order[k].filter(id => (!starred || stars.has(id)) &&
        (!query || this.index.get(id).includes(query)))
      if (ids.length) groups[k] = this.cards(k, {ids, round: this.state.rounds[k]})
    }
    return this.view(day, starred ? 'stars' : 'search', groups)
  }
}
function toggle(ids, id) {
  const i = ids.indexOf(id)
  if (i === -1) ids.push(id)
  else ids.splice(i, 1)
  return i === -1
}
