const CHAVE = 'merch_basic_auth'

export function salvarCredenciais(usuario, senha) {
  sessionStorage.setItem(CHAVE, btoa(unescape(encodeURIComponent(`${usuario}:${senha}`))))
}

export function limparCredenciais() {
  sessionStorage.removeItem(CHAVE)
}

export function temCredenciais() {
  return Boolean(sessionStorage.getItem(CHAVE))
}

// Chamada a /api com o login salvo; devolve o JSON ou lanca Error com a mensagem da API.
export async function api(caminho, opcoes = {}) {
  const headers = new Headers(opcoes.headers || {})
  const cred = sessionStorage.getItem(CHAVE)
  if (cred) headers.set('Authorization', `Basic ${cred}`)
  if (opcoes.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  const res = await fetch(caminho, { ...opcoes, headers })
  if (res.status === 401) {
    const erro = new Error('Sessao expirada. Entre novamente.')
    erro.status = 401
    throw erro
  }
  const dados = await res.json().catch(() => ({}))
  if (!res.ok) {
    const d = dados.detail
    const msg = typeof d === 'string' ? d : Array.isArray(d) && d[0]?.msg ? `Dados invalidos: ${d[0].msg}` : `Erro ${res.status}`
    throw new Error(msg)
  }
  return dados
}
