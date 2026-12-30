import {MODULES, PAIRS, pairIndex, shiftDay, today, weekday} from './lib/study-core.mjs'
import {Replica, PrivateAssets, CACHE_KEY, LOGIN_KEY, target, forget, formulaPaths} from './client.mjs'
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
let images = [], zoom = 1, active = false, connected = false
let assets, session, imageURL, imageSerial = 0, cacheNotice = ''
let imagePaths = [], cacheJob = null
const networkHint = '当前网络未连上 GitHub，本地学习记录已安全暂存，切到稳定网络后点顶部云朵即可同步。'
const networkError = e => !navigator.onLine || ['AbortError', 'TypeError', 'TimeoutError'].includes(e.name) || e.status >= 500
const localDemo = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
const revealed = new Set()

function status(value, pending = false) {
  text('#status', value)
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
  debounce = setTimeout(() => sync(), 1100)
}
function record() {
  try { replica.save(); saving = true }
  catch { saving = false; warn('本机空间不足，请立即导出备份并保持页面打开。') }
  queue()
}
async function sync(initial = false) {
  if (!active || busy) return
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
    status('已同步 · r' + replica.rev)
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

function reset() {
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
  if (tab === 'extra') tab = 'study'
  lastToday = now
  reset()
  if (active) render()
}
function currentView(advance) {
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
  text('#title', {study: current ? '今日学习' : '学习记录', empty: '学习日历', review: '本周复习', extra: '周末新卡',
    search: '全库搜索', stars: '星标专刷', stats: '本轮进度', sample: '工作日样板'}[type])
  const hint = {empty: '仅查看日期 · 不派新题', stars: '集中复习标记过的卡片',
    search: '词语、常识与公式', stats: '已收藏 ' + view.stars + ' 张星标卡',
    sample: '只读预览 · 不计入进度', review: view.start?.slice(5) + ' 至 ' + view.end?.slice(5) + ' · 已学可翻看，未学可补勾'}
  if (type === 'study' || type === 'extra') {
    const pair = pairTitle(view.modules)
    const tip = type === 'extra' ? '切换新卡模块组合' : '切换今日模块组合'
    $('#sub').innerHTML = (current || type === 'extra' ? btn('pair', icon('refresh') + pair,
      'title="' + tip + '" aria-label="' + tip + '"') : pair) +
      '<span>' + icon('clock') + '约 ' + view.minutes + ' 分钟</span>'
  } else text('#sub', hint[type])
  $('#bar').max = Math.max(1, view.count)
  $('#bar').value = view.done
  text('#count', view.done + ' / ' + view.count + ' 已掌握')
  $('#meter').hidden = ['empty', 'sample'].includes(type) || (type === 'search' && !view.count)
}
function checkin({streak, review_summary: plans, heatmap}, now) {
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
    (streak.today_count ? '今日已打卡' : '今日待打卡') + '</strong></div><div class="metrics">' +
    metrics.map(([title, n, unit]) => '<div><strong>' + n + '<small> ' + unit + '</small></strong><small>' +
      title + '</small></div>').join('') + '</div><div class="row heat-head"><b>近 16 周</b>' +
    '<small class="legend">少' + legend + '多</small></div>' +
    '<div class="heat-viewport"><div class="heatmap" aria-label="学习热力图">' +
    '<div class="heat-week weekdays"><span></span>' + labels + '</div>' + weeks + '</div></div>' +
    '<output id="heatTip" aria-live="polite">' + now + ' · 完成 ' + streak.today_count + ' 张</output>' +
    '<p class="review-summary">间隔复习 · 到期 ' + plans.due + ' 张　/　计划中 ' + plans.scheduled + ' 张</p></article>'
}
function showHeatTip(cell) {
  text('#heatTip', cell.title)
  $('.heat-cell.selected')?.classList.remove('selected')
  cell.classList.add('selected')
}
function stats() {
  const now = today(), s = engine.getProgressSummary(now)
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
function card(c, number) {
  const word = c.kind === 'words', formula = c.kind === 'formulas', sample = tab === 'sample'
  const review = c.review_stage !== undefined
  const label = word ? c.group.replace(/[【】]/g, '') + ' · ' + c.topic :
    formula ? '资料公式 · ' + c.module : '常识 · 第 ' + c.number + ' 题'
  const prompt = word ? c.emphasis : formula ? c.prompt : ''
  const hidden = engine.state.prefs.mask && !revealed.has(c.id)
  const lines = word ? [['辨析', c.nuance], ['释意', c.meaning]] :
    formula ? [['公式', c.answer], ['提示', c.note]] : [['原书答案', c.answer]]
  const answers = lines.filter(([, v]) => v && v !== '/').map(([tag, v]) =>
    '<p><b>' + tag + '</b><span>' + esc(v) + '</span></p>').join('')
  const title = esc(word ? c.word : formula ? c.point : c.question)
  const attr = ' data-id="' + esc(c.id) + '"'
  const mark = (isStar, on, disabled, caption) => btn(isStar ? 'star' : 'done',
    icon(isStar ? 'star' : on ? 'tick' : 'ring'), attr + ' aria-label="' + caption + '" aria-pressed="' + on +
    '" data-round="' + c.round + '"' + (disabled ? ' disabled' : ''))
  const badge = review ? '第 ' + c.review_days + ' 天复习' : String(number).padStart(2, '0')
  const actions = review ? '<div class="review-actions">' + btn('forgot', '忘了', attr) +
    btn('remember', '记住了', attr) + '</div>' : ''
  return '<article class="card ' + c.kind + (review ? ' due-card' : c.done ? ' mastered' : '') + '"' + attr + '>' +
    '<div class="row"><small><em>' + badge + '</em>' + esc(label) +
    ' · P' + esc(c.page) + (c.archived ? ' · 已归档' : '') + '</small><div class="marks">' +
    mark(true, c.star, sample, c.star ? '取消星标' : '添加星标') +
    (review ? '' : view.mode === 'review' && c.done ? '<span class="learned">已学</span>' :
      mark(false, c.done, sample || c.archived, c.archived ? '已归档' : c.done ? '取消掌握' : '已掌握')) +
    '</div></div><h3>' + title + '</h3>' + (prompt && prompt !== '/' ? '<p class="prompt">' + esc(prompt) + '</p>' : '') +
    (hidden ? btn('reveal', icon('eye') + '点击揭晓' + (word ? '释意与辨析' : '答案'), attr) :
      '<div class="answers">' + answers + (formula ? btn('image', icon('book') + '查看原表切片' +
      (c.extra_views ? ' / 手写图谱 · P6' : ''), attr) : '') + '</div>') + actions + '</article>'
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
  for (const b of document.querySelectorAll('nav button')) {
    b.setAttribute('aria-pressed', b.dataset.tab === tab || ['sample', 'extra'].includes(tab) && b.dataset.tab === 'study')
  }
  $('#query').hidden = tab !== 'search'
  if (tab === 'stats') {
    $('#studyActions').hidden = $('#batchNotice').hidden = true
    return stats()
  }
  view = currentView(advance)
  hero()
  const due = day === today() ? view.due_reviews ?? [] : []
  const dueIds = new Set(due.map(c => c.id))
  const groups = Object.fromEntries(view.modules.map(k =>
    [k, view.groups[k].filter(c => !dueIds.has(c.id) && (!unlearnedOnly || !c.done))]))
  filters(groups, due.length > 0)
  const list = (module ? [module] : view.modules).flatMap(k => groups[k])
  if (newIds.size) list.sort((a, b) => Number(newIds.has(b.id)) - Number(newIds.has(a.id)))
  const reviews = due.length ? '<h2 class="due-title">间隔复习 · 到期 ' + due.length + ' 张</h2>' +
    due.slice(0, reviewLimit).map((c, i) => card(c, i+1)).join('') +
    (due.length > reviewLimit ? btn('moreReviews', '更多复习 · 还有 ' + (due.length-reviewLimit) + ' 张') : '') +
    (list.length ? '<h2 class="batch-title">' + (view.mode === 'review' ? '本周复习' : '今日学习') + '</h2>' : '') : ''
  $('#list').innerHTML = reviews + (list.length ? list.slice(0, limit).map((c, i) => card(c, i+1)).join('') :
    due.length ? '' : empty())
  $('#more').hidden = list.length <= limit
  text('#more', '再显示 ' + Math.min(page, list.length - limit) + ' 张 · 剩余 ' + (list.length - limit) + ' 张')
}
function clearImage() {
  imageSerial++
  $('#image').removeAttribute('src')
  $('#image').hidden = true
  if (imageURL) URL.revokeObjectURL(imageURL)
  imageURL = null
}
async function showImage(index) {
  clearImage()
  const serial = imageSerial
  const [title, path] = images[index]
  zoom = 1
  $('#image').style.width = '100%'
  $('#image').alt = title + ' · 如未显示，请联网加载原图'
  text('#imageStatus', '正在读取原图…')
  $('#paper').scrollTo(0, 0)
  $('#views').innerHTML = images.map(([label], i) => btn('view', esc(label),
    'data-index="' + i + '" aria-pressed="' + (i === index) + '"')).join('')
  try {
    const blob = await assets.read(path)
    if (serial !== imageSerial || !active) return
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
  $('#options').elements.theme.value = prefs.theme
  $('#quotas').innerHTML = MODULES.map(k => '<label>' + names[k] + '<input name="' + k +
    '" type="number" inputmode="numeric" min="1" max="40" value="' + prefs.quotas[k] + '" required></label>').join('')
  $('#prefs').showModal()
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
async function action(b) {
  const {act, id, k, round, index, tab: next, zoom: factor} = b.dataset
  if (next) return navigate(next, next === 'study' ? today() : day)
  if (factor) {
    zoom = Number(factor) ? Math.max(.5, Math.min(5, zoom * Number(factor))) : 1
    $('#image').style.width = (100 * zoom) + '%'
    return
  }
  switch (act) {
    case 'today': return navigate('study', today())
    case 'prev': case 'next': return navigate('study', shiftDay(day, act === 'prev' ? -1 : 1))
    case 'sample': return navigate('sample')
    case 'stats': return navigate('stats')
    case 'heat': return showHeatTip(b)
    case 'moreReviews': reviewLimit += 8; break
    case 'remember': case 'forgot':
      if (day !== today()) return dateCheck()
      engine.recordReview(id, act === 'remember', day)
      revealed.delete(id)
      record()
      break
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
    case 'image': {
      const item = engine.items.get(id)
      text('#caption', item.module + ' · P' + item.page)
      images = [['原表切片', item.slice], ['整页原表', item.full],
        ...(item.extra_views ?? []).map(v => [v.label, v.path])]
      $('#viewer').showModal()
      return showImage(0)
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
  $('#settings').onclick = showSettings
  $('#sync').onclick = () => sync()
  $('#picker').onchange = e => { if (e.target.validity.valid && e.target.value) navigate('study', e.target.value) }
  $('#query').oninput = () => {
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
    engine.configure({theme: fields.theme.value, quotas, today: today()})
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
      replica.incorporate(event.newValue)
      render()
      if (replica.dirty) queue()
      else status('已同步 · r' + replica.rev)
    }
  })
  document.addEventListener('visibilitychange', () => {
    if (!active) return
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
