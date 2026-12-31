import {MODULES, PAIRS, pairIndex, shiftDay, today, weekday} from './lib/study-core.mjs'
import {APP_NAME, APP_VERSION, BANK_SCHEMA_VERSION, STATE_SCHEMA_VERSION} from './lib/version.mjs'
import {Replica, PrivateAssets, CACHE_KEY, LOGIN_KEY, target, forget, formulaPaths, formulaViews, FocusDeck} from './client.mjs'
import {API_BASE, BANK, GitHubStore, checkConfig, unwrapState} from './lib/github-store.mjs'

const $ = selector => document.querySelector(selector)
const text = (id, value) => { $(id).textContent = value }
const esc = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const icon = name => '<svg aria-hidden="true"><use href="#' + name + '"/></svg>'
const names = {words: '1000词', questions: '常识', formulas: '资料公式'}
const pairTitle = pair => pair.map(k => names[k]).join(' + ')
const btn = (act, title, attrs = '') => '<button data-act="' + act + '" ' + attrs + '>' + title + '</button>'
const page = 32
let replica, engine, view, tab = 'study', day = today(), lastToday = day
let module = '', limit = page, reviewLimit = 8, focus = false, busy = false, debounce, queryTimer, saving = true
let unlearnedOnly = false, newIds = new Set(), batchNotice = '', extraPair = PAIRS[0]
let single = false, deck = new FocusDeck(), microMode = false, micro = null
let pendingOnly = true, undo = null
const earlySeen = new Set()
let images = [], zoom = 1, active = false, connected = false
let assets, session, imageURL, imageSerial = 0, cacheNotice = ''
let imagePaths = [], cacheJob = null
const networkHint = '当前网络未连上 GitHub，本地学习记录已安全暂存，切到稳定网络后点顶部云朵即可同步。'
const networkError = e => !navigator.onLine || ['AbortError', 'TypeError', 'TimeoutError'].includes(e.name) || e.status >= 500
const localDemo = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
const revealed = new Set()

function status(value, pending = false) {
  text('#status', value)
  $('#sync').title = value === '已同步' ? '已同步 · r' + replica.rev : '立即同步'
  $('#sync').classList.toggle('pending', pending)
}
function warn(value = '') {
  text('#warning', value)
  $('#warning').hidden = !value
}
function lock(message) {
  active = connected = false
  session?.abort()
  cacheJob = null
  clearTimeout(debounce)
  clearTimeout(queryTimer)
  clearImage()
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close()
  $('#app').hidden = true
  $('#lock').hidden = false
  $('#list').replaceChildren()
  $('#thumb').replaceChildren()
  reset()
  single = false
  $('#pass').value = ''
  $('#forget').hidden = !localStorage.getItem(LOGIN_KEY)
  text('#notice', message)
}
async function login(input, manual = false) {
  const button = $('#login .primary')
  button.disabled = true
  text('#notice', '正在解锁…')
  session?.abort()
  const current = session = new AbortController()
  try {
    const config = checkConfig(input)
    const saved = JSON.parse(localStorage.getItem(LOGIN_KEY))
    if (saved && target(saved) !== target(config)) throw Error('切换仓库前请先同步或导出，再退出登录。')
    const store = new GitHubStore(config, {apiBase: localDemo ? location.origin : API_BASE, signal: current.signal})
    if (manual) {
      await store.guard()
      if (current.signal.aborted) return
      localStorage.setItem(LOGIN_KEY, JSON.stringify(config))
    }
    $('#repo').value = config.repo
    $('#branch').value = config.branch
    $('#pass').value = ''
    text('#notice', '正在读取私有题库…')
    assets = new PrivateAssets(store, config, message => {
      if (!current.signal.aborted) warn(cacheNotice = message)
    })
    const bank = await assets.read(BANK)
    if (current.signal.aborted) return
    imagePaths = formulaPaths(bank.formulas)
    try { replica = new Replica(bank, localStorage, store, CACHE_KEY + target(config)) }
    catch { throw Error('本机存档无法校验。已保留原内容，请先备份浏览器存储。') }
    engine = replica.engine
    text('#account', config.repo + ' · ' + config.branch + ' · Token 仅保存在本机')
    active = true
    text('#notice', '正在取回学习进度…')
    if (!replica.base) await sync(true)
    if (!active || current.signal.aborted) return
    $('#lock').hidden = true
    $('#app').hidden = false
    render()
    if (!connected && replica.base) sync()
  } catch (error) {
    if (!current.signal.aborted) lock(error.message)
  } finally { button.disabled = false }
}
function queue() {
  clearTimeout(debounce)
  status(navigator.onLine ? '待同步' : '离线暂存', true)
  // Keep the rating durable locally, but don't publish a reversible reviewed_today entry.
  if (undo) return
  debounce = setTimeout(() => sync(), 1100)
}
function record() {
  try { replica.save(); saving = true }
  catch { saving = false; warn('本机空间不足，请立即导出备份并保持页面打开。') }
  queue()
}
async function sync(initial = false) {
  if (!active || busy || undo) return
  clearTimeout(debounce)
  busy = true
  status('同步中…')
  try {
    if (!navigator.onLine) throw Error('设备离线')
    const current = replica
    const changed = await current.exchange()
    if (!active || current !== replica) return
    connected = true
    saving = true
    warn(cacheNotice)
    status('已同步')
    if (changed) dismissUndo()
    if (!initial && (changed || view?.mode === 'empty')) render()
    if (replica.dirty) queue()
  } catch (e) {
    connected = false
    if (!active) return
    if (e.status === 401) return lock('Token 无效或已过期，请更新后解锁。本机学习记录已保留。')
    if (e.message.includes('公开仓库')) return lock(e.message)
    if (e.name === 'QuotaExceededError') saving = false
    status(saving ? '本机暂存' : '保存失败', true)
    if (!saving) warn('本机存储空间不足，请立即导出备份。')
    else if (networkError(e)) warn(networkHint + (replica.base ? '' : '首次派题需先连上云端。'))
    else warn(e.message + '。本机记录已保留，请检查后点顶部云朵重试。')
  } finally { busy = false }
}

function dismissUndo() {
  if (!undo) return
  clearTimeout(undo.timer)
  undo = null
  $('#undoBar').hidden = true
  if (active && replica.dirty) queue()
}
function offerUndo(card, act, state, checked) {
  undo = {card, state, checked, timer: setTimeout(dismissUndo, 3000)}
  text('#undoBar span', '已评' + {forgot: '忘了', familiar: '眼熟', know: '秒懂'}[act])
  $('#undoBar').hidden = false
}
function undoRating() {
  if (!undo) return
  if (lastToday !== today()) return dateCheck()
  const {card, state, checked} = undo
  dismissUndo()
  engine.replaceState(state)
  if (checked !== undefined) engine.checked.set(card.id, checked)
  earlySeen.delete(card.id)
  deck.restore(card)
  revealed.add(card.id)
  record()
  render()
  window.scrollTo(0, 0)
}
function reset() {
  dismissUndo()
  earlySeen.clear()
  pendingOnly = true
  deck = new FocusDeck()
  microMode = false
  micro = null
  module = ''
  limit = page
  reviewLimit = 8
  focus = false
  unlearnedOnly = false
  newIds.clear()
  batchNotice = ''
  revealed.clear()
}
function navigate(next, date = day) {
  lastToday = today()
  tab = next
  day = date
  reset()
  render()
  window.scrollTo(0, 0)
  if (tab === 'search') $('#query').focus()
}
function dateCheck() {
  const now = today()
  if (now === lastToday) return
  if (day === lastToday) day = now
  if (tab === 'extra' || tab === 'tomorrow') tab = 'study'
  lastToday = now
  reset()
  if (active) render()
}
function currentView(advance) {
  if (tab === 'tomorrow') {
    const plan = engine.getTomorrowReviews(today())
    // Familiar/forgotten cards can remain due tomorrow. Show each once per visit.
    const items = plan.items.filter(c => !earlySeen.has(c.id))
    return engine.view(plan.day, 'tomorrow', {}, {items, count: earlySeen.size + items.length, done: earlySeen.size})
  }
  if (tab === 'stars') return engine.search('', {starred: true, day})
  if (tab === 'search') return $('#query').value.trim() ? engine.search($('#query').value, {day}) :
    engine.view(day, 'search', {})
  if (tab === 'sample') return engine.getSample(day)
  if (tab === 'extra') {
    const previous = view?.mode === 'extra' ? view : null
    const ids = previous && MODULES.every(k => previous.rounds[k] === engine.state.rounds[k]) ? previous.ids : null
    return engine.getExtraStudy(day, extraPair, ids, {advance, previousQuotas: previous?.quotas})
  }
  const schedule = day === today() && (connected || !!replica.base)
  const before = engine.state
  const result = engine.getDayView(day, {schedule, focus})
  if (engine.state !== before) record()
  return result
}
function hero() {
  const current = day === today(), type = view.mode
  $('#calendar').hidden = tab !== 'study'
  $('#today').hidden = current
  $('#picker').value = day
  text('#day', (day.slice(0, 4) !== today().slice(0, 4) ? day.slice(0, 4) + '年' : '') +
    Number(day.slice(5, 7)) + '月' + Number(day.slice(-2)) + '日  周' + '一二三四五六日'[weekday(day)])
  text('#title', micro ? '轻松看三张' : {study: current ? '今日学习' : '学习记录', empty: '学习日历', review: '本周复习', extra: '周末新卡',
    search: '全库搜索', stars: '星标专刷', stats: '本轮进度', sample: '工作日样板', tomorrow: '提前刷明天'}[type])
  const hint = {empty: '仅查看日期 · 不派新题', stars: '集中复习标记过的卡片',
    search: '词语、常识与公式', stats: '已收藏 ' + view.stars + ' 张星标卡',
    sample: '只读预览 · 不计入进度', review: view.start?.slice(5) + ' 至 ' + view.end?.slice(5) + ' · 已学只读，未学可补勾'}
  if (type === 'tomorrow') {
    $('#sub').innerHTML = '不占今日新卡与到期配额，秒懂将直接进阶' +
      (view.items.length ? btn('today', icon('left') + '返回便签') : '')
  } else if (micro) {
    text('#sub', micro.completed ? '今天就到这里也好' : '还剩 ' + micro.cards.length + ' 张，慢慢来')
  } else if (type === 'study' || type === 'extra') {
    const pair = pairTitle(view.modules)
    const tip = type === 'extra' ? '切换新卡模块组合' : '切换今日模块组合'
    $('#sub').innerHTML = (current || type === 'extra' ? btn('pair', icon('refresh') + pair,
      'title="' + tip + '" aria-label="' + tip + '"') : pair) +
      '<span>' + icon('clock') + '约 ' + view.minutes + ' 分钟</span>'
  } else text('#sub', hint[type])
  const done = micro?.done ?? view.done, count = micro?.target ?? view.count
  $('#bar').max = Math.max(1, count)
  $('#bar').value = done
  text('#count', type === 'stats' ? done + ' / ' + count + ' 已掌握' : '已混过 ' + done + ' / ' + count)
  $('#meter').hidden = ['empty', 'sample'].includes(type) || (type === 'search' && !view.count)
}
function checkin({streak, review_summary: plans, heatmap, leaves}, now) {
  const metrics = [['当前连签', streak.current_streak, '天'], ['最长连签', streak.longest_streak, '天'],
    ['累计打卡', streak.active_days, '天'], ['今日完成', streak.today_count, '张']]
  const labels = [...'一二三四五六日'].map((day, i) => '<span>' + (i % 2 ? '' : '周' + day) + '</span>').join('')
  const weeks = Array.from({length: 16}, (_, w) => {
    const i = w * 7, month = heatmap[i].date.slice(5, 7)
    const showMonth = w ? heatmap[i-7].date.slice(5, 7) !== month : heatmap[7].date.slice(5, 7) === month
    const cells = heatmap.slice(i, i+7).map(({date, count, level}) => {
      const title = date + ' · 完成 ' + count + ' 张'
      return btn('heat', '', 'class="heat-cell" data-level="' + level + '" data-date="' + date +
        '" title="' + title + '" aria-label="' + title + '"' + (date === now ? ' aria-current="date"' :
          date > now ? ' data-time="future"' : ''))
    }).join('')
    return '<div class="heat-week"><span>' + (showMonth ? Number(month) + '月' : '') + '</span>' + cells + '</div>'
  }).join('')
  const legend = [0,1,2,3,4].map(i => '<i data-level="' + i + '"></i>').join('')
  return '<article class="checkin"><div class="row"><h2>学习打卡</h2><strong>' +
    (streak.today_count ? '今日已打卡' : leaves.used_today ? '今天已保签' : '今日待打卡') + '</strong></div><div class="metrics">' +
    metrics.map(([title, n, unit]) => '<div><strong>' + n + '<small> ' + unit + '</small></strong><small>' +
      title + '</small></div>').join('') + '</div><div class="row heat-head"><b>近 16 周</b>' +
    '<small class="legend">少' + legend + '多</small></div>' +
    '<div class="heat-viewport"><div class="heatmap" aria-label="学习热力图">' +
    '<div class="heat-week weekdays"><span></span>' + labels + '</div>' + weeks + '</div></div>' +
    '<output id="heatTip" aria-live="polite">' + now + ' · 完成 ' + streak.today_count + ' 张</output>' +
    '<div class="review-plan"><p class="review-summary">间隔复习 · 今日到期 ' + plans.due + ' 张　/　明日预计 ' +
    plans.tomorrow + ' 张　/　计划中 ' + plans.scheduled + ' 张</p>' +
    (plans.tomorrow ? btn('tomorrow', '提前刷明天的闪回', 'class="wide"') : '') + '</div></article>'
}
function showHeatTip(cell) {
  text('#heatTip', cell.title)
  $('.heat-cell.selected')?.classList.remove('selected')
  cell.classList.add('selected')
}
function stats() {
  const now = today(), before = engine.state, s = engine.getProgressSummary(now)
  if (engine.state !== before && (replica.base || connected)) record()
  view = {...s, mode: 'stats', count: s.total}
  hero()
  $('#filters').innerHTML = ''
  $('#more').hidden = true
  $('#list').innerHTML = checkin(s, now) + MODULES.map(k => {
    const group = s.groups[k]
    const full = group.done === group.total
    return '<article class="stat ' + k + '"><div class="row"><h2>' + names[k] +
      '</h2><span>第 ' + group.round + ' 轮</span></div><progress max="' + group.total +
      '" value="' + group.done + '"></progress><div class="row"><strong>' + group.done + ' / ' +
      group.total + '</strong>' + (full ? btn('round', '开启下一轮', 'data-k="' + k + '"') :
      '<small>下一张 · ' + (group.cursor + 1) + '</small>') + '</div></article>'
  }).join('') + '<aside>完成一个模块后可开启下一轮。旧批次归档，星标会保留。</aside>'
  showLatestWeek()
}
function showLatestWeek() {
  const viewport = $('.heat-viewport')
  if (viewport) viewport.scrollLeft = viewport.scrollWidth
}
function filters(groups, hasDue) {
  if (module && !view.modules.includes(module)) module = ''
  const count = view.modules.reduce((sum, k) => sum + groups[k].length, 0)
  const tabs = ['', ...view.modules].map(k => btn('filter',
    (names[k] || '全部') + ' <small>' + (k ? groups[k].length : count) + '</small>',
    'data-k="' + k + '" aria-pressed="' + (k === module) + '"')).join('')
  const mask = engine.state.prefs.mask
  $('#filters').innerHTML = (view.modules.length || hasDue ?
    '<div class="tabs">' + tabs + '</div>' + btn('mask', icon(mask ? 'mask' : 'eye') +
      (mask ? '默写中' : '默写'), 'aria-pressed="' + mask + '"') : '')
  let actions = ''
  if (view.mode === 'study' && day === today()) {
    actions = btn('unlearned', icon(unlearnedOnly ? 'tick' : 'ring') + '只看未学', 'aria-pressed="' + unlearnedOnly + '"') +
      (module ? '<small>只追加' + names[module] + '</small>' : '') + btn('append', '再学一批', 'class="primary"')
  } else if (view.mode === 'review') {
    actions = (view.modules.length ? btn('focus', icon('star') + '仅看未掌握或星标', 'aria-pressed="' + focus + '"') : '') +
      btn('extra', '继续学新卡', 'class="primary"')
  } else if (view.mode === 'extra') {
    actions = btn('review', icon('left') + '返回本周复习') + btn('nextExtra', '换一批新卡', 'class="primary"')
  }
  $('#studyActions').innerHTML = actions
  $('#studyActions').hidden = !actions
  const notice = batchNotice || (view.count && view.done === view.count ? '' : view.message) || ''
  text('#batchNotice', notice)
  $('#batchNotice').hidden = !notice
}
const masked = c => engine.state.prefs.mask && !revealed.has(c.id)
const readOnly = c => tab === 'sample' || c.archived ||
  (view.mode === 'review' && c.done && c.review_stage === undefined)

function ratings(c) {
  const attr = 'data-id="' + esc(c.id) + '" data-round="' + c.round + '"' + (masked(c) ? ' disabled' : '')
  return '<div class="review-actions">' + btn('forgot', '忘了', attr) +
    btn('familiar', '眼熟', attr) + btn('know', '秒懂', attr) + '</div>'
}

function noteLine(c, attr) {
  const copy = c.user_note ? '<p><b>口诀</b><span>' + esc(c.user_note) + '</span></p>' : ''
  return '<div class="memo">' + copy + btn('note', c.user_note ? '改口诀' : '写口诀',
    attr + (tab === 'sample' ? ' disabled' : '')) + '</div>'
}
function countNote() {
  const count = [...$('#noteInput').value].length
  text('#noteCount', count + ' / 200' + (count > 200 ? ' 超出上限' : ''))
  $('[data-act=saveNote]').disabled = count > 200
}
function openNote(id) {
  if (tab === 'sample') return
  $('#noteEditor').dataset.id = id
  $('#noteInput').value = engine.state.notes[id] ?? ''
  countNote()
  $('#noteEditor').showModal()
}
function saveNote(clear) {
  const editor = $('#noteEditor')
  if (!editor.open || tab === 'sample') return
  engine.setNote(editor.dataset.id, clear ? '' : $('#noteInput').value)
  record()
  editor.close()
  render()
}

function card(c, number) {
  const word = c.kind === 'words', formula = c.kind === 'formulas', sample = tab === 'sample'
  const review = c.review_stage !== undefined
  const label = word ? c.group.replace(/[【】]/g, '') + ' · ' + c.topic :
    formula ? '资料公式 · ' + c.module : '常识 · 第 ' + c.number + ' 题'
  const prompt = word ? c.emphasis : formula ? c.prompt : ''
  const hidden = masked(c)
  const lines = word ? [['辨析', c.nuance], ['释义', c.meaning]] :
    formula ? [['公式', c.answer], ['提示', c.note]] : [['原书答案', c.answer]]
  const answers = lines.filter(([, v]) => v && v !== '/').map(([tag, v]) =>
    '<p><b>' + tag + '</b><span>' + esc(v) + '</span></p>').join('')
  const title = esc(word ? c.word : formula ? c.point : c.question)
  const attr = ' data-id="' + esc(c.id) + '"'
  const mark = (isStar, on, disabled, caption) => btn(isStar ? 'star' : 'done',
    icon(isStar ? 'star' : on ? 'tick' : 'ring'), attr + ' aria-label="' + caption + '" aria-pressed="' + on +
    '" data-round="' + c.round + '"' + (disabled ? ' disabled' : ''))
  const badge = review ? '第 ' + c.review_days + ' 天复习' : String(number).padStart(2, '0')
  const actions = single || hidden || readOnly(c) ? '' : ratings(c)
  let body = answers
  if (formula && !hidden) {
    const [slice] = formulaViews(c)
    const title = slice.title + (c.extra_views?.length ? ' / 手写图谱' : '')
    body = (slice.boxes.length ? '' : answers) + '<div class="formula-tools">' +
      btn('image', icon('book') + title, attr) + btn('compare', '纯文字对照', attr) + '</div>'
  }
  return '<article class="card ' + c.kind + (review ? ' due-card' : c.done ? ' mastered' : '') + '"' + attr + '>' +
    '<div class="row"><small><em>' + badge + '</em>' + esc(label) +
    ' · P' + esc(c.page) + (c.archived ? ' · 已归档' : '') + '</small><div class="marks">' +
    mark(true, c.star, sample, c.star ? '取消星标' : '添加星标') +
    (review ? '' : view.mode === 'review' && c.done ? '<span class="learned">已学</span>' :
      mark(false, c.done, sample || c.archived, c.archived ? '已归档' : c.done ? '取消掌握' : '已掌握')) +
    '</div></div><h3>' + title + '</h3>' + (prompt && prompt !== '/' ? '<p class="prompt">' + esc(prompt) + '</p>' : '') +
    (hidden ? btn('reveal', icon('eye') + '点击揭晓' + (word ? '释义与辨析' : '答案'), attr) :
      '<div class="answers">' + body + noteLine(c, attr) + '</div>') + actions + '</article>'
}
function quickActions() {
  const current = tab === 'study' && day === today() && ['review', 'study'].includes(view.mode)
  $('#quick').hidden = !current
  if (current) {
    const leaves = engine.state.leaves
    const used = leaves.used_days.includes(day)
    $('#quick').innerHTML = btn('micro', microMode ? '恢复完整' : '不想背？只看 3 张',
      'aria-pressed="' + microMode + '"') + btn('leave', used ? '已请假 · 保签' : '请假条 · ' + leaves.balance + ' 张',
      'title="保签，到期闪回顺延到明天"' + (used || !leaves.balance ? ' disabled' : ''))
  }
  $('#flash').hidden = !current || !view.due_total
  $('#flash').innerHTML = $('#flash').hidden ? '' :
    '<h2 class="due-title">到期闪回 · ' + view.due_reviews.length + ' 张</h2><strong>不占新卡配额</strong>' +
    '<p>加星 → 次日 → 3天 → 7天 → 毕业</p>' + (view.due_deferred ?
      '<p>每日上限 ' + view.due_cap + ' 张，已有 ' + view.due_deferred + ' 张顺延至后续日期</p>' : '')
}

function finished() {
  if (tab === 'tomorrow') return '<aside class="empty"><h2>明天的闪回看完了，歇一歇吧</h2>' +
    btn('today', '返回便签') + '</aside>'
  if (micro) {
    const message = !micro.target ? '今天没有待看的卡，歇一歇吧' : engine.state.activity[day] ?
      '今日打卡完成 · 又省下一次死记硬背' : '这几张看完了 · 点眼熟或秒懂可打卡'
    return '<aside class="empty"><h2>' + message + '</h2></aside>'
  }
  return '<aside class="empty"><p>这一批看完了，歇一歇吧</p>' + btn('single', '回到长列表') + '</aside>'
}

function singleCard(cards) {
  const filter = !micro && tab !== 'tomorrow'
  const c = deck.show(filter && pendingOnly ? cards.filter(i => !i.done || i.review_stage !== undefined) : cards)
  const done = micro?.done ?? (tab === 'tomorrow' ? earlySeen.size : deck.seen.size)
  const count = micro?.target ?? done + deck.queue.length
  const slots = Math.min(count, 9)
  const start = Math.max(0, Math.min(done - 4, count - slots))
  const dots = Array.from({length: slots}, (_, i) =>
    '<i class="' + (i+start < done ? 'passed' : i+start === done ? 'current' : '') + '"></i>').join('')
  $('#steps').hidden = !count && !(filter && cards.length)
  $('#steps').innerHTML = '<span>已混过 ' + done + ' / ' + count + '</span><span class="dots">' + dots + '</span>' +
    (filter ? btn('pendingOnly', pendingOnly ? '只看未掌握' : '含已掌握', 'aria-pressed="' + pendingOnly + '"') : '') +
    (c && deck.queue.length > 1 ? btn('skip', '下一张' + icon('right')) : '')
  const list = $('#list')
  if (c) list.innerHTML = card(c, done + 1)
  else if (count || tab === 'tomorrow') list.innerHTML = finished()
  else if (cards.length) list.innerHTML = '<aside class="empty"><p>这一批都已掌握。关闭「只看未掌握」可查看全部。</p></aside>'
  else list.innerHTML = empty()
  $('#thumb').hidden = !c || readOnly(c)
  $('#thumb').innerHTML = $('#thumb').hidden ? '' : ratings(c)
  $('#more').hidden = true
}

function empty() {
  const search = $('#query').value.trim()
  const messages = {
    search: search ? '没有找到匹配项，试试更短的关键词。' : '输入关键词开始查找，可搜索答案。',
    stars: '点亮卡片上的星星，就能在这里集中复习。',
    review: focus ? '没有待复习的卡片。' : '本周还没有派发过卡片。',
    study: batchNotice ? '可以关闭「只看未学」查看今天的全部卡片。' : unlearnedOnly ?
      '没有待学卡片，可再学一批或关闭「只看未学」。' : '本轮已经完成，前往进度开启下一轮。',
    extra: '当前没有可换的新卡，试试其他组合或查看进度。',
    empty: day > today() ? '预计学习 ' + pairTitle(view.suggested || []) + '，当天打开才会派题。' : '这天没有学习记录。'
  }
  return '<aside class="empty">' + icon('book') + '<p>' + messages[view.mode] + '</p>' +
    (['empty', 'review'].includes(view.mode) ? btn('sample', '预览工作日样板') : '') +
    (['study', 'extra'].includes(view.mode) ? btn('stats', '查看进度') : '') + '</aside>'
}
function render(advance = false) {
  const theme = engine.state.prefs.theme
  document.documentElement.dataset.theme = theme
  $('meta[name="theme-color"]').content = theme === 'dark' ? '#192523' : '#f7f5ee'
  const section = {sample: 'study', extra: 'study', tomorrow: 'stats'}[tab] ?? tab
  for (const b of document.querySelectorAll('nav button')) b.setAttribute('aria-pressed', b.dataset.tab === section)
  $('#query').hidden = tab !== 'search'
  $('#single').hidden = tab === 'stats'
  $('#single').setAttribute('aria-pressed', single)
  text('#single', single ? '长列表' : '单卡聚焦')
  $('#app').classList.toggle('single', single && tab !== 'stats')
  $('#app').classList.toggle('early', tab === 'tomorrow')
  $('#steps').hidden = $('#thumb').hidden = true
  $('#thumb').replaceChildren()
  $('#filters').hidden = single || microMode || tab === 'tomorrow'
  if (tab === 'stats') {
    $('#quick').hidden = $('#flash').hidden = true
    $('#studyActions').hidden = $('#batchNotice').hidden = true
    return stats()
  }
  view = currentView(advance)
  if (tab !== 'study' || day !== today() || !(replica.base || connected)) microMode = false
  micro = microMode ? engine.selectMicroCards(day) : null
  hero()
  const due = micro ? micro.cards.filter(c => c.review_stage !== undefined) :
    day === today() ? view.due_reviews ?? [] : []
  quickActions()
  if (tab === 'tomorrow') {
    $('#studyActions').hidden = $('#batchNotice').hidden = true
    $('#filters').replaceChildren()
    if (single) return singleCard(view.items)
    $('#list').innerHTML = view.items.length ? view.items.slice(0, limit).map((c, i) => card(c, i+1)).join('') : finished()
    $('#more').hidden = view.items.length <= limit
    text('#more', '更多复习 · 还有 ' + Math.max(0, view.items.length - limit) + ' 张')
    return
  }
  // A deferred review can also be present in an already issued batch.
  const blocked = day === today() && view.due_total ? engine.dueIds(day) : new Set()
  const groups = Object.fromEntries(view.modules.map(k =>
    [k, view.groups[k].filter(c => !blocked.has(c.id) && (single || !unlearnedOnly || !c.done))]))
  filters(groups, due.length > 0)
  if (micro || single) $('#studyActions').hidden = true
  const list = micro ? micro.cards.filter(c => c.review_stage === undefined) :
    (module ? [module] : view.modules).flatMap(k => groups[k])
  if (newIds.size) list.sort((a, b) => Number(newIds.has(b.id)) - Number(newIds.has(a.id)))
  if (micro?.completed) {
    $('#list').innerHTML = finished()
    $('#more').hidden = true
    return
  }
  if (single) return singleCard([...due, ...list])
  const reviews = due.length ? due.slice(0, reviewLimit).map((c, i) => card(c, i+1)).join('') +
    (due.length > reviewLimit ? btn('moreReviews', '更多复习 · 还有 ' + (due.length-reviewLimit) + ' 张') : '') +
    (list.length ? '<h2 class="batch-title">' + (view.mode === 'review' ? '本周复习' : '今日学习') + '</h2>' : '') : ''
  $('#list').innerHTML = reviews + (list.length ? list.slice(0, limit).map((c, i) => card(c, i+1)).join('') :
    due.length ? '' : empty())
  $('#more').hidden = list.length <= limit
  text('#more', '再显示 ' + Math.min(page, list.length - limit) + ' 张 · 剩余 ' + (list.length - limit) + ' 张')
}
function clearImage() {
  imageSerial++
  $('#blocks').replaceChildren()
  $('#comparison').replaceChildren()
  $('#image').removeAttribute('src')
  $('#image').hidden = true
  if (imageURL) URL.revokeObjectURL(imageURL)
  imageURL = null
}
async function showImage(index) {
  clearImage()
  const serial = imageSerial
  const {title, path, boxes = [], text: copy} = images[index]
  $('#views').innerHTML = images.map(({title}, i) => btn('view', esc(title),
    'data-index="' + i + '" aria-pressed="' + (i === index) + '"')).join('')
  $('#comparison').hidden = !!path
  $('#surface').hidden = $('.zoom').hidden = !path
  for (const act of ['cover', 'uncover']) $('[data-act=' + act + ']').hidden = !boxes.length
  $('#paper').scrollTo(0, 0)
  text('#imageStatus', '')
  if (!path) return text('#comparison', copy)
  zoom = 1
  $('#surface').style.width = '100%'
  $('#image').alt = title + ' · 如未显示，请联网加载原图'
  text('#imageStatus', '正在读取原图…')
  try {
    const blob = await assets.read(path)
    if (serial !== imageSerial || !active) return
    for (const [i, box] of boxes.entries()) {
      const block = document.createElement('button')
      block.dataset.act = 'block'
      block.setAttribute('aria-label', '第 ' + (i+1) + ' 处，轻点揭开或盖上')
      block.setAttribute('aria-pressed', 'false')
      Object.assign(block.style, {left: box.x*100+'%', top: box.y*100+'%',
        width: box.w*100+'%', height: box.h*100+'%'})
      $('#blocks').append(block)
    }
    $('#image').src = imageURL = URL.createObjectURL(blob)
    $('#image').hidden = false
    text('#imageStatus', '')
  } catch (err) {
    if (serial === imageSerial) text('#imageStatus', err.message + '。请联网后重试。')
  }
}
function cacheProgress(count, note = '') {
  const complete = count === imagePaths.length
  const button = $('#cacheImages')
  button.disabled = !!cacheJob?.paused || (!cacheJob && complete)
  button.textContent = cacheJob ? (cacheJob.paused ? '正在暂停…' : '暂停缓存') : '缓存全部公式原图（离线可用）'
  text('#cacheStatus', '已缓存 ' + count + ' / ' + imagePaths.length + ' 张' +
    (complete ? ' · 离线可用' : note ? ' · ' + note : ''))
}
async function refreshCacheCount(note = '') {
  const current = assets
  if (cacheJob) return
  $('#cacheImages').disabled = true
  try {
    const count = await current.cachedFormulas(imagePaths)
    if (active && current === assets && !cacheJob) cacheProgress(count, note)
  } catch {
    if (active && current === assets) text('#cacheStatus', '无法使用离线缓存，请检查浏览器存储权限。')
  }
}
async function cacheImages() {
  if (cacheJob) {
    cacheJob.paused = true
    cacheProgress(cacheJob.count)
    return
  }
  const job = cacheJob = {paused: false, count: 0}
  let note = ''
  try {
    await assets.cacheFormulas(imagePaths, count => {
      if (job !== cacheJob) return
      job.count = count
      cacheProgress(count, '正在逐张缓存…')
    }, () => job.paused)
    if (job.paused) note = '已暂停，再点一次继续'
  } catch (e) {
    note = (networkError(e) ? '网络中断，联网后' : e.message + '，处理后') + '再点一次继续'
  } finally {
    if (job === cacheJob) {
      cacheJob = null
      await refreshCacheCount(note)
    }
  }
}
function showSettings() {
  const prefs = engine.settings()
  const fields = $('#options').elements
  fields.theme.value = prefs.theme
  fields.auto_star_on_forgot.checked = prefs.auto_star_on_forgot
  fields.review_words.checked = prefs.review_words
  fields.daily_review_cap.value = prefs.daily_review_cap
  $('#quotas').innerHTML = MODULES.map(k => '<label>' + names[k] + '<input name="' + k +
    '" type="number" inputmode="numeric" min="1" max="40" value="' + prefs.quotas[k] + '" required></label>').join('')
  $('#prefs').showModal()
  $('#prefs').scrollTop = 0
  refreshCacheCount()
}
function download() {
  const file = new Blob([JSON.stringify(engine.state, null, 2)], {type: 'application/json'})
  const a = document.createElement('a')
  a.href = URL.createObjectURL(file)
  a.download = 'user_state.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30000)
}
async function restore() {
  const file = $('#file').files[0]
  $('#file').value = ''
  if (!file) return
  try {
    if (busy) return alert('正在同步，请稍后导入。')
    const state = unwrapState(JSON.parse(await file.text()), engine.owners)
    if (busy) return alert('正在同步，请稍后导入。')
    const count = Object.values(state.done).flat().length
    if (!confirm('备份含 ' + count + ' 张已掌握、' + state.stars.length +
      ' 张星标。将合并日期和同轮记录，保留较高轮次。确认导入？')) return
    replica.restore(state)
    $('#prefs').close()
    reset()
    record()
    render()
  } catch (e) { alert('导入未完成，请检查文件和存储空间。' + e.message) }
}
async function logout() {
  const pending = busy || replica?.dirty || !saving || !active
  if (!confirm((pending ? '未同步的改动会丢失，建议先导出。' : '') +
    '退出将清除本机 Token、离线进度、题库和所有原图，保留 GitHub 记录。继续吗？')) return
  lock('正在清除…')
  $('#login .primary').disabled = true
  try {
    await forget()
    location.reload()
  } catch {
    text('#notice', '未能完成清理，请清除此站点的浏览器数据。')
    $('#login .primary').disabled = false
    $('#forget').hidden = false
  }
}
function moveCard(back) {
  if (!single || !deck.current || deck.queue.length < 2) return
  dismissUndo()
  revealed.delete(deck.current.id)
  if (back) deck.prev()
  else deck.skip()
  render()
  window.scrollTo(0, 0)
}
function bindSwipe() {
  const list = $('#list')
  let start
  list.addEventListener('touchstart', e => {
    start = null
    if (!single || e.touches.length !== 1 || !e.target.closest('.card') ||
        e.target.closest('button, input, textarea, select, a, [contenteditable], dialog, .heat-viewport') ||
        $('dialog[open]')) return
    const touch = e.touches[0]
    start = {x: touch.clientX, y: touch.clientY, finger: touch.identifier, card: deck.current}
  }, {passive: true})
  list.addEventListener('touchcancel', () => { start = null })
  list.addEventListener('touchend', e => {
    const from = start
    start = null
    if (!from || e.touches.length || from.card !== deck.current || $('dialog[open]')) return
    const touch = e.changedTouches[0]
    if (touch.identifier !== from.finger) return
    const dx = touch.clientX - from.x, dy = touch.clientY - from.y
    if (Math.abs(dx) <= 48 || Math.abs(dx) <= Math.abs(dy) * 1.5) return
    // Cancel the compatibility click before replacing the card, even on the last card.
    if (e.cancelable) e.preventDefault()
    moveCard(dx > 0)
  }, {passive: false})
}
async function action(b) {
  const {act, id, k, round, index, tab: next, zoom: factor} = b.dataset
  if (act === 'undo') return undoRating()
  dismissUndo()
  if (next) return navigate(next, next === 'study' ? today() : day)
  if (factor) {
    zoom = Number(factor) ? Math.max(.5, Math.min(5, zoom * Number(factor))) : 1
    $('#surface').style.width = (100 * zoom) + '%'
    return
  }
  switch (act) {
    case 'single': case 'pendingOnly':
      if (act === 'single') single = !single
      pendingOnly = act === 'single' || !pendingOnly
      deck = new FocusDeck()
      revealed.clear()
      render()
      return window.scrollTo(0, 0)
    case 'skip': return moveCard(false)
    case 'micro': {
      const enable = !microMode
      reset()
      microMode = enable
      render()
      return window.scrollTo(0, 0)
    }
    case 'leave': {
      if (day !== today() || tab !== 'study') return dateCheck()
      const result = engine.useLeave(day)
      batchNotice = result.ok ? '今天放自己一马 · 已保签，到期闪回顺延至明天' : result.message
      if (result.ok) record()
      break
    }
    case 'today': return navigate('study', today())
    case 'prev': case 'next': return navigate('study', shiftDay(day, act === 'prev' ? -1 : 1))
    case 'sample': return navigate('sample')
    case 'stats': return navigate('stats')
    case 'tomorrow': return navigate('tomorrow', today())
    case 'note': return openNote(id)
    case 'saveNote': return saveNote(false)
    case 'clearNote': return saveNote(true)
    case 'heat': return showHeatTip(b)
    case 'moreReviews': reviewLimit += 8; break
    case 'know': case 'familiar': case 'forgot': {
      if (lastToday !== today()) {
        dateCheck()
        return
      }
      const early = tab === 'tomorrow'
      const c = single ? deck.current : (view.items ?? micro?.cards ??
        [...(view.due_reviews ?? []), ...Object.values(view.groups).flat()]).find(item => item.id === id)
      if (!c || c.id !== id || readOnly(c) || masked(c)) return
      const before = single && structuredClone(engine.state), checked = engine.checked.get(id)
      engine.rateCard(id, act, {today: today(), roundNumber: Number(round), earlyReview: early})
      if (early) earlySeen.add(id)
      if (single) {
        deck.finish(id)
        offerUndo(c, act, before, checked)
      }
      revealed.delete(id)
      batchNotice = ''
      record()
      render()
      if (single) window.scrollTo(0, 0)
      return
    }
    case 'filter': module = k; limit = page; batchNotice = ''; break
    case 'unlearned':
      unlearnedOnly = !unlearnedOnly
      newIds.clear()
      batchNotice = ''
      limit = page
      render()
      return window.scrollTo(0, 0)
    case 'append': {
      if (view.mode !== 'study' || day !== today()) return
      const old = new Set(Object.values(view.groups).flat().map(c => c.id))
      const result = engine.appendMoreBatch(day, module || null)
      if (result.added) record()
      newIds = new Set(Object.values(result.groups).flat().map(c => c.id).filter(id => !old.has(id)))
      batchNotice = result.message || '已追加 ' + result.added + ' 张'
      unlearnedOnly = true
      limit = page
      revealed.clear()
      render()
      return window.scrollTo(0, 0)
    }
    case 'extra': extraPair = PAIRS[0]; return navigate('extra')
    case 'review': return navigate('study')
    case 'nextExtra':
      reset()
      render(true)
      return window.scrollTo(0, 0)
    case 'focus': focus = !focus; module = ''; limit = page; break
    case 'more': limit += page; break
    case 'reveal':
      if (!engine.state.prefs.mask) return
      if (revealed.has(id)) revealed.delete(id)
      else revealed.add(id)
      break
    case 'mask':
      engine.configure({mask: !engine.state.prefs.mask})
      revealed.clear()
      record()
      break
    case 'pair': {
      const pair = PAIRS[(pairIndex(view.modules) + 1) % PAIRS.length]
      if (view.mode === 'extra') extraPair = pair
      else if (view.mode === 'study' && day === today()) {
        engine.setDayPair(day, pair)
        record()
      } else return
      reset()
      break
    }
    case 'star': case 'done':
      if (tab === 'sample') return
      if (act === 'done') {
        if (view.mode === 'review' && engine.state.done[engine.owners.get(id)].includes(id)) return
        engine.toggleItemDone(id, Number(round))
        batchNotice = ''
      } else engine.toggleItemStar(id)
      record()
      break
    case 'round':
      if (!confirm('开启' + names[k] + '下一轮？已发批次会归档，星标保留。')) return
      engine.startNextRound(k)
      record()
      break
    case 'cover': case 'uncover':
      for (const block of $('#blocks').children) block.setAttribute('aria-pressed', act === 'uncover')
      return
    case 'block':
      b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true')
      return
    case 'image': case 'compare': {
      const item = engine.items.get(id)
      text('#caption', item.module + ' · P' + item.page)
      images = formulaViews(item)
      $('#viewer').showModal()
      return showImage(act === 'compare' ? images.length - 1 : 0)
    }
    case 'view': return showImage(Number(index))
    case 'close': return b.closest('dialog').close()
    case 'export': return download()
    case 'import': return $('#file').click()
    case 'cacheImages': return cacheImages()
    case 'logout': return logout()
    default: return
  }
  render()
}
function bind() {
  bindSwipe()
  document.title = APP_NAME
  text('#versions', '程序版本 v' + APP_VERSION + '　题库版本 v' + BANK_SCHEMA_VERSION +
    '　存档版本 v' + STATE_SCHEMA_VERSION)
  addEventListener('resize', showLatestWeek)
  for (const event of ['mouseover', 'focusin']) {
    $('#list').addEventListener(event, e => {
      if (e.target.matches('.heat-cell')) showHeatTip(e.target)
    })
  }
  for (const parent of ['.cover', '.hero']) $(parent).prepend($('#scene').content.cloneNode(true))
  $('#login').onsubmit = e => {
    e.preventDefault()
    login({repo: $('#repo').value, branch: $('#branch').value, token: $('#pass').value}, true)
  }
  $('#forget').onclick = logout
  $('#viewer').onclose = clearImage
  $('#noteInput').oninput = countNote
  $('#noteEditor').onclose = e => {
    if (!e.target.open) {
      $('#noteInput').value = ''
      delete e.target.dataset.id
    }
  }
  $('#settings').onclick = showSettings
  $('#sync').onclick = () => { dismissUndo(); sync() }
  $('#picker').onchange = e => { if (e.target.validity.valid && e.target.value) navigate('study', e.target.value) }
  $('#query').oninput = () => {
    dismissUndo()
    clearTimeout(queryTimer)
    queryTimer = setTimeout(() => { if (active && tab === 'search') { reset(); render() } }, 160)
  }
  document.addEventListener('click', e => {
    if (!active) return
    const b = e.target.closest('button')
    if (b) action(b).catch(err => alert(err.message))
    else if (e.target.closest('.card')) action({dataset: {act: 'reveal', id: e.target.closest('.card').dataset.id}})
  })
  $('#options').onsubmit = e => {
    e.preventDefault()
    const fields = e.currentTarget.elements
    const changed = MODULES.filter(k => fields[k].value !== fields[k].defaultValue)
    const quotas = Object.fromEntries(changed.map(k => [k, Number(fields[k].value)]))
    engine.configure({theme: fields.theme.value, quotas, today: today(),
      auto_star_on_forgot: fields.auto_star_on_forgot.checked, review_words: fields.review_words.checked,
      daily_review_cap: Number(fields.daily_review_cap.value)})
    if (changed.length) batchNotice = ''
    $('#prefs').close()
    record()
    render()
    if (changed.length && ['study', 'extra'].includes(view.mode)) window.scrollTo(0, 0)
  }
  $('#file').onchange = restore
  addEventListener('pageshow', event => {
    if (event.persisted) location.reload()
  })
  addEventListener('online', () => sync())
  addEventListener('offline', () => {
    if (!active) return
    status(saving ? '离线暂存' : '保存失败', true)
    if (saving) warn(networkHint)
  })
  addEventListener('storage', event => {
    if (event.key === LOGIN_KEY || event.key === null) {
      lock('登录状态已更新')
      location.reload()
      return
    }
    if (!active) return
    if (event.key === replica.key && event.newValue) {
      dismissUndo()
      replica.incorporate(event.newValue)
      render()
      if (replica.dirty) queue()
      else status('已同步')
    }
  })
  document.addEventListener('visibilitychange', () => {
    if (!active) return
    if (document.hidden) dismissUndo()
    if (!document.hidden) dateCheck()
    if (!document.hidden || replica.dirty) sync()
  })
  setInterval(() => { if (active && !document.hidden) { dateCheck(); sync() } }, 60000)
}
export async function start(message) {
  bind()
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js', {scope: './', updateViaCache: 'none'}).catch(() => {})
  const saved = localStorage.getItem(LOGIN_KEY)
  $('#forget').hidden = !saved
  if (!saved) return lock(message || (localDemo ? '本机预演，请只使用演示 Token。' : ''))
  await login(JSON.parse(saved))
  if (message && active) warn(message)
}
