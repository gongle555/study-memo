// Shared by the browser and Node tests.
export const MODULES = ['words', 'questions', 'formulas']
export const PAIRS = [['words', 'questions'], ['formulas', 'questions'], ['words', 'formulas']]
const SECONDS = {words: 50, questions: 30, formulas: 90}
const REVIEW_INTERVALS = [1, 3, 7]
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
  return {version: 1, anchor: null, days: {}, quotas: {words: 15, questions: 20, formulas: 6},
    prefs: {theme: 'paper', mode: 'normal', opacity: 100, compact: false, mask: true, position: null},
    stars: [], reviews: {}, activity: {}, rounds: byModule(() => 1), done: byModule(() => [])}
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
function reviewable(owners, id) {
  const kind = owner(owners, id)
  return kind === 'questions' || kind === 'formulas' && owners.reviewFormulas?.has(id)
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
  if (backfill || !own(s, 'reviews')) s = {reviews: {}, activity: {}, ...s}
  check(fields(s, Object.keys(original)) && s.version === 1 && record(s.days))
  check(s.anchor === null ? !Object.keys(s.days).length : weekday(s.anchor) < 5, '无效的日期基准')
  const p = s.prefs
  check(fields(p, Object.keys(original.prefs)) && ['paper', 'dark'].includes(p.theme) &&
    ['normal', 'desktop', 'top'].includes(p.mode) && Number.isInteger(p.opacity) &&
    p.opacity >= 55 && p.opacity <= 100 && typeof p.mask === 'boolean' && typeof p.compact === 'boolean' &&
    (p.position === null || (Array.isArray(p.position) && p.position.length === 2 &&
      p.position.every(x => Number.isInteger(x) && Math.abs(x) < 100000))), '无效的显示设置')
  checkQuotas(s.quotas)
  check(fields(s.rounds, MODULES) && fields(s.done, MODULES))
  ids(s.stars)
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
  check(record(s.reviews) && record(s.activity), '无效的复习或打卡记录')
  for (const [id, plan] of Object.entries(s.reviews)) {
    check(reviewable(owners, id) && fields(plan, ['stage', 'due', 'last']) &&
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

function schedule(s, id, day, stage = 0) {
  s.reviews[id] = {stage, due: shiftDay(day, REVIEW_INTERVALS[stage]), last: day}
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
    this.items = new Map(MODULES.flatMap(k => bank[k].map(item => [item.id, item])))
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
  nextBatch(k, day, exclude = [], {wrap = false, limit = this.state.quotas[k]} = {}) {
    const done = new Set([...this.state.done[k], ...exclude]), ids = []
    for (const [id, plan] of Object.entries(this.state.reviews)) if (plan.due <= day) done.add(id)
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
    return ids.map(id => ({...this.items.get(id), kind: k, done: archived || done.has(id),
      star: stars.has(id), archived, round}))
  }
  getDueReviews(day = today()) {
    const plans = this.state.reviews
    if (!Object.keys(plans).length) return []
    const cards = ['questions', 'formulas'].flatMap(k => {
      const ids = this.order[k].filter(id => own(plans, id) && plans[id].due <= day)
      return this.cards(k, {round: this.state.rounds[k], ids})
    })
    for (const c of cards) {
      const {stage, due} = plans[c.id]
      Object.assign(c, {review_stage: stage, review_days: REVIEW_INTERVALS[stage], due})
    }
    return cards.sort((a, b) => a.due === b.due ? 0 : a.due < b.due ? -1 : 1)
  }
  view(date, mode, groups, extra = {}) {
    const modules = Object.keys(groups), cards = Object.values(groups).flat()
    const seconds = modules.reduce((n, k) => n + SECONDS[k] * groups[k].length, 0)
    if (['study', 'review', 'empty'].includes(mode)) extra.due_reviews = this.getDueReviews(date)
    return {date, mode, modules, groups, count: cards.length, done: cards.filter(c => c.done).length,
      minutes: Math.ceil(seconds / 60), ...extra}
  }
  getDayView(day = today(), {schedule = true, focus = false} = {}) {
    if (weekday(day) >= 5) return this.getWeekReview(day, {focus})
    const entry = this.state.days[day]
    if (!entry && schedule) return this.setDayPair(day, this.pair(day))
    if (!entry) return this.view(day, 'empty', {}, {suggested: this.pair(day), anchored: !!this.state.anchor})
    return this.view(day, 'study', Object.fromEntries(entry.pair.map(k => [k, this.cards(k, entry.batches[k])])))
  }
  setDayPair(day, pair) {
    check(weekday(day) < 5 && pairIndex(pair) >= 0, '仅工作日可选择两种不同模块')
    this.edit(s => {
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
        if (reviewable(this.owners, id)) schedule(s, id, day)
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
      if (value && reviewable(this.owners, id) && !own(s.reviews, id)) schedule(s, id, day)
      return value
    })
  }
  recordReview(id, remembered, day = today()) {
    const plan = this.state.reviews[id]
    check(plan && plan.due <= day && typeof remembered === 'boolean', '请选择已到期的复习卡')
    this.edit(s => {
      const values = s.done[this.owners.get(id)]
      if (remembered) {
        if (!values.includes(id)) values.push(id)
        countActivity(s, day)
        const stage = plan.stage + 1
        if (stage === REVIEW_INTERVALS.length) delete s.reviews[id]
        else schedule(s, id, day, stage)
      } else {
        if (values.includes(id)) values.splice(values.indexOf(id), 1)
        schedule(s, id, day)
      }
    })
    this.checked.delete(id)
  }
  startNextRound(k) {
    check(this.state.done[k]?.length === this.order[k]?.length && MODULES.includes(k), '本轮尚未完成')
    return this.edit(s => {
      s.done[k] = []
      return ++s.rounds[k]
    })
  }
  getProgressSummary(day = today()) {
    const groups = byModule(k => {
      const done = new Set(this.state.done[k]), first = this.order[k].findIndex(id => !done.has(id))
      return {done: done.size, total: this.order[k].length, cursor: first < 0 ? done.size : first,
        round: this.state.rounds[k]}
    })
    const {activity, reviews} = this.state
    const active = Object.keys(activity).filter(d => d <= day).sort()
    let previous = -2, run = 0, longest = 0
    for (const key of active) {
      const ordinal = serial(key)
      run = ordinal === previous + 1 ? run + 1 : 1
      longest = Math.max(longest, run)
      previous = ordinal
    }
    const streak = {current_streak: serial(day) - previous <= 1 ? run : 0, longest_streak: longest,
      active_days: active.length, today_count: activity[day] ?? 0}
    const plans = Object.values(reviews)
    const review_summary = {due: plans.filter(p => p.due <= day).length, scheduled: plans.length}
    const first = shiftDay(day, -weekday(day) - 15*7)
    const heatmap = Array.from({length: 112}, (_, i) => {
      const date = shiftDay(first, i)
      const count = date <= day ? (activity[date] ?? 0) : 0
      return {date, count, level: [1, 5, 15, 30].filter(n => count >= n).length}
    })
    return {groups, streak, review_summary, heatmap, done: MODULES.reduce((n, k) => n + groups[k].done, 0),
      total: this.items.size, stars: this.state.stars.length}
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
