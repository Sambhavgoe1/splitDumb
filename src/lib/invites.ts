export const PENDING_INVITE_KEY = 'splitdumb_pending_invite'

export function getPendingInvite() {
  try {
    return window.localStorage.getItem(PENDING_INVITE_KEY)
  } catch {
    return null
  }
}

export function createInviteUrl(origin: string, inviteCode: string) {
  const appUrl = new URL(import.meta.env.BASE_URL, origin)
  appUrl.searchParams.set('join', inviteCode)
  return appUrl.toString()
}

export function capturePendingInvite() {
  if (typeof window === 'undefined') return

  const currentUrl = new URL(window.location.href)
  const basePath = new URL(import.meta.env.BASE_URL, currentUrl.origin).pathname.replace(/\/$/, '')
  const relativePath = currentUrl.pathname.startsWith(`${basePath}/`)
    ? currentUrl.pathname.slice(basePath.length + 1)
    : currentUrl.pathname.replace(/^\//, '')
  const pathInvite = relativePath.match(/^join\/([^/]+)\/?$/)
  const inviteCode = currentUrl.searchParams.get('join') ?? pathInvite?.[1]

  if (!inviteCode) return

  try {
    window.localStorage.setItem(PENDING_INVITE_KEY, inviteCode)
  } catch {
    return
  }

  currentUrl.searchParams.delete('join')
  if (pathInvite) currentUrl.pathname = basePath ? `${basePath}/` : '/'
  window.history.replaceState(window.history.state, '', `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`)
}