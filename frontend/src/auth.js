// Sessão do portal: no login o servidor devolve um token, que vai em cada chamada
// /api como "Authorization: Bearer <token>". A senha só trafega no login.
const STORAGE_KEY = 'crm_sessao'

export function saveToken(token) {
  sessionStorage.setItem(STORAGE_KEY, token)
}

export function clearCredentials() {
  sessionStorage.removeItem(STORAGE_KEY)
  sessionStorage.removeItem('crm_basic_auth') // formato antigo
}

export function getToken() {
  return sessionStorage.getItem(STORAGE_KEY)
}

export function isStoredAuthenticated() {
  return Boolean(getToken())
}

// Encerra a sessão no servidor (best-effort) e limpa o navegador.
export async function logoutServer() {
  const token = getToken()
  clearCredentials()
  if (!token) return
  try {
    await _originalFetch('/api/logout', { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
  } catch {
    // ignora: a sessão expira sozinha
  }
}

// Patch window.fetch once at module load — auto-injects Authorization header for /api calls
const _originalFetch = window.fetch.bind(window)
window.fetch = async function authFetch(input, init = {}) {
  const token = getToken()
  if (token && typeof input === 'string' && input.startsWith('/api')) {
    const headers = new Headers(init.headers || {})
    if (!headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`)
    }
    const res = await _originalFetch(input, { ...init, headers })
    // Sessão expirou ou o usuário foi desativado: volta para o login.
    if (res.status === 401 && input !== '/api/logout') {
      clearCredentials()
      window.dispatchEvent(new CustomEvent('sessao-expirada'))
    }
    return res
  }
  return _originalFetch(input, init)
}
