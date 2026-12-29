// Strip the bearer credential before importing any modules. Ignore query strings and custom API hosts.
{
  function takeLink() {
    const fragment = location.hash
    if (!fragment.startsWith('#gh=')) return ''
    history.replaceState(null, '', location.pathname + location.search)
    try {
      const bytes = Uint8Array.from(atob(fragment.slice(4).replaceAll('-', '+').replaceAll('_', '/')),
        c => c.charCodeAt(0))
      const {r, b, t} = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes))
      if (![r, b, t].every(v => typeof v === 'string' && v.trim())) throw Error()
      const key = 'study-memo.gh.' + new URL('./', location.href).pathname + '|login'
      const old = JSON.parse(localStorage.getItem(key))
      if (old && (old.repo.toLowerCase() !== r.toLowerCase() || old.branch !== b)) {
        return '已保留原仓库。切换前请先同步或导出，再退出登录。'
      }
      localStorage.setItem(key, JSON.stringify({repo: r, branch: b, token: t}))
      return ''
    } catch { return '二维码无效或存储不可用，请重新扫码或手动填写。' }
  }
  const error = takeLink()
  // A scanner may reuse an already open tab, which only changes its fragment.
  addEventListener('hashchange', () => {
    if (!location.hash.startsWith('#gh=')) return
    const message = takeLink()
    if (message) alert(message)
    else location.reload()
  })
  addEventListener('DOMContentLoaded', async () => {
    try {
      const {start} = await import('./app.mjs')
      await start(error)
    } catch {
      document.querySelector('#notice').textContent = '加载失败，请检查网络、存储空间并刷新。'
    }
  }, {once: true})
}
