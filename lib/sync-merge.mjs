import {freshState, MODULES, validateState} from './study-core.mjs'

export const GEOMETRY = ['position', 'mode', 'opacity', 'compact']
const union = (a, b) => [...new Set([...a, ...b])]
function combine(a, b, original = []) {
  const old = new Set(original), left = new Set(a), right = new Set(b)
  // Bits present in the base require both copies. New bits require either copy.
  return union(a, b).filter(id => !old.has(id) || (left.has(id) && right.has(id)))
}
const sameIds = (a, b) => a.length === b.length && a.every((id, i) => id === b[i])
function batchIds(left, right, ancestor, mastered) {
  if (ancestor?.round !== left.round) return union(left.ids, right.ids)
  const original = ancestor.ids
  const unchanged = sameIds(left.ids, original)
  if (unchanged || sameIds(right.ids, original) || sameIds(left.ids, right.ids)) {
    const changed = unchanged ? right.ids : left.ids
    const present = new Set(changed)
    if (!original.some(id => mastered?.has(id) && !present.has(id))) return [...changed]
  }
  // Restore a concurrent completion in its original position, never add unrelated done IDs.
  const old = new Set(original), a = new Set(left.ids), b = new Set(right.ids)
  const kept = original.filter(id => (a.has(id) && b.has(id)) || mastered?.has(id))
  return kept.concat(union(left.ids, right.ids).filter(id => !old.has(id)))
}
function empty(s) {
  return !s.anchor && !Object.keys(s.days).length && !s.stars.length &&
    !Object.keys(s.reviews).length && !Object.keys(s.activity).length &&
    MODULES.every(k => !s.done[k].length && s.rounds[k] === 1)
}
function descends(s, base) {
  const blank = empty(s) && !empty(base) && !Object.keys(base.activity).length && !Object.keys(base.reviews).length
  return !blank && (!base.anchor || !!s.anchor) && Object.keys(base.days).every(day => s.days[day]) &&
    MODULES.every(k => s.rounds[k] >= base.rounds[k])
}

const samePlan = (a, b) => a === b || (a && b && a.stage === b.stage && a.last === b.last && a.due === b.due)
function choosePlan(a, b, before) {
  if (samePlan(a, before)) return b
  if (samePlan(b, before)) return a
  if (!a || !b) return a ?? b
  if (a.last !== b.last) return a.last > b.last ? a : b
  if (a.stage !== b.stage) return a.stage > b.stage ? a : b
  return a.due < b.due ? a : b
}

export function mergeStates(local, remote, base, owners, {desktop = true} = {}) {
  local = validateState(local, owners)
  remote = validateState(remote, owners)
  if (base != null) {
    base = validateState(base, owners)
    // A lost file / restored older snapshot cannot express intentional deletions.
    if (!descends(local, base) || !descends(remote, base)) {
      return mergeStates(local, mergeStates(remote, base, null, owners), null, owners, {desktop})
    }
  }
  const out = freshState()
  out.anchor = [local.anchor, remote.anchor].filter(Boolean).sort()[0] ?? null
  const choose = (section, k) => {
    const before = (base ?? out)[section][k]
    return local[section][k] === before ? remote[section][k] : local[section][k]
  }
  for (const k of MODULES) {
    out.quotas[k] = choose('quotas', k)
    const round = out.rounds[k] = Math.max(local.rounds[k], remote.rounds[k])
    const marks = s => s?.rounds[k] === round ? s.done[k] : []
    out.done[k] = combine(marks(local), marks(remote), marks(base))
  }
  out.stars = combine(local.stars, remote.stars, base?.stars)
  for (const id of union(Object.keys(local.reviews), Object.keys(remote.reviews))) {
    const plan = choosePlan(local.reviews[id], remote.reviews[id], base?.reviews[id])
    if (plan) out.reviews[id] = {...plan}
  }
  for (const date of union(Object.keys(local.activity), Object.keys(remote.activity)).sort()) {
    const a = local.activity[date] ?? 0, b = remote.activity[date] ?? 0
    const count = base ? a - (base.activity[date] ?? 0) + b : Math.max(a, b)
    if (count > 0) out.activity[date] = count
  }
  for (const key of ['theme', 'mask']) out.prefs[key] = choose('prefs', key)
  for (const key of GEOMETRY) out.prefs[key] = structuredClone((desktop ? local : remote).prefs[key])

  const mastered = Object.fromEntries(MODULES.map(k => [k, new Set(out.done[k])]))
  for (const day of union(Object.keys(local.days), Object.keys(remote.days)).sort()) {
    const a = local.days[day], b = remote.days[day]
    if (!a || !b) {
      out.days[day] = structuredClone(a ?? b)
      continue
    }
    const previous = base?.days[day]
    const unchanged = previous?.pair.join() === a.pair.join()
    const batches = {}
    out.days[day] = {pair: [...(unchanged ? b : a).pair], batches}
    for (const k of MODULES) {
      const x = a.batches[k], y = b.batches[k]
      if (!x && !y) continue
      if (x?.round === y?.round) {
        const marks = x.round === out.rounds[k] ? mastered[k] : null
        batches[k] = {round: x.round, ids: batchIds(x, y, previous?.batches[k], marks)}
      } else batches[k] = structuredClone(!y || x?.round > y.round ? x : y)
    }
  }
  return validateState(out, owners)
}
