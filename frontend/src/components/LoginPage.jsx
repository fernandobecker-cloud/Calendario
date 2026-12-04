import { useEffect, useState } from 'react'
import { saveToken } from '../auth'

const CAMPO =
  'rounded-lg border border-slate-300 px-3 py-2 text-slate-900 outline-none transition focus:border-brand-500 focus:ring-2 focus:ring-brand-200'
const BOTAO =
  'mt-2 w-full rounded-lg bg-brand-600 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-50'

async function postar(url, corpo) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(corpo),
  })
  const payload = await res.json().catch(() => null)
  if (!res.ok) {
    const detalhe = payload?.detail
    throw new Error(typeof detalhe === 'string' ? detalhe : res.status === 422 ? 'Dados inválidos.' : 'Erro ao conectar ao servidor.')
  }
  return payload
}

// Login em duas etapas: 1) login; 2) código recebido no Teams ou senha, conforme o cadastro.
export default function LoginPage({ onLogin, sessionMessage }) {
  const [etapa, setEtapa] = useState('login') // 'login' | 'senha' | 'codigo'
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [codigo, setCodigo] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [aviso, setAviso] = useState('')
  const [espera, setEspera] = useState(0)

  // Contagem para liberar o "reenviar código" (o servidor aceita 1 envio por minuto).
  useEffect(() => {
    if (espera <= 0) return undefined
    const id = setTimeout(() => setEspera((s) => s - 1), 1000)
    return () => clearTimeout(id)
  }, [espera])

  const executar = async (fn) => {
    setError('')
    setLoading(true)
    try {
      await fn()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro inesperado.')
    } finally {
      setLoading(false)
    }
  }

  const entrarCom = (payload) => {
    saveToken(payload.token)
    onLogin(payload)
  }

  const pedirCodigoOuSenha = () =>
    executar(async () => {
      const r = await postar('/api/login/iniciar', { username: username.trim() })
      if (r.metodo === 'senha') {
        setEtapa('senha')
        setAviso('')
      } else {
        setEtapa('codigo')
        setCodigo('')
        setEspera(60)
        setAviso(`Se o login estiver cadastrado, você recebeu um código no chat do Teams (app Workflows). Ele vale por ${r.minutos || 10} minutos.`)
      }
    })

  const continuar = (e) => {
    e.preventDefault()
    pedirCodigoOuSenha()
  }

  const entrarSenha = (e) => {
    e.preventDefault()
    executar(async () => entrarCom(await postar('/api/login', { username: username.trim(), password })))
  }

  const entrarCodigo = (e) => {
    e.preventDefault()
    executar(async () => entrarCom(await postar('/api/login/codigo', { username: username.trim(), codigo: codigo.trim() })))
  }

  const voltar = () => {
    setEtapa('login')
    setPassword('')
    setCodigo('')
    setError('')
    setAviso('')
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-4">
      <img
        src="https://link.iplace.com.br/custloads/1091660394/md_250883.png"
        alt="iPlace"
        className="mb-6 object-contain"
        style={{ width: '685px', height: '320px', maxWidth: '100%' }}
      />

      <div className="w-full max-w-sm">
        <div className="mb-6 text-center">
          <p className="text-sm text-slate-500">Acesse com suas credenciais</p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-soft">
          {sessionMessage && !error && etapa === 'login' && (
            <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              {sessionMessage}
            </div>
          )}
          {error && <div className="mb-4 rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>}
          {aviso && !error && (
            <div className="mb-4 rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-800">{aviso}</div>
          )}

          {etapa === 'login' && (
            <form onSubmit={continuar} className="space-y-4">
              <label className="flex flex-col gap-1.5 text-sm">
                <span className="font-medium text-slate-700">Usuário ou e-mail</span>
                <input type="text" required autoFocus autoComplete="username" autoCapitalize="none"
                  value={username} onChange={(e) => setUsername(e.target.value)} className={CAMPO} />
              </label>
              <button type="submit" disabled={loading} className={BOTAO}>
                {loading ? 'Aguarde...' : 'Continuar'}
              </button>
            </form>
          )}

          {etapa === 'senha' && (
            <form onSubmit={entrarSenha} className="space-y-4">
              <p className="text-sm text-slate-600">Entrando como <b>{username.trim()}</b></p>
              <label className="flex flex-col gap-1.5 text-sm">
                <span className="font-medium text-slate-700">Senha</span>
                <input type="password" required autoFocus autoComplete="current-password"
                  value={password} onChange={(e) => setPassword(e.target.value)} className={CAMPO} />
              </label>
              <button type="submit" disabled={loading} className={BOTAO}>
                {loading ? 'Entrando...' : 'Entrar'}
              </button>
              <button type="button" onClick={voltar} className="w-full text-center text-sm text-slate-500 hover:underline">
                Trocar usuário
              </button>
            </form>
          )}

          {etapa === 'codigo' && (
            <form onSubmit={entrarCodigo} className="space-y-4">
              <p className="text-sm text-slate-600">Entrando como <b>{username.trim()}</b></p>
              <label className="flex flex-col gap-1.5 text-sm">
                <span className="font-medium text-slate-700">Código de 6 dígitos</span>
                <input type="text" inputMode="numeric" autoComplete="one-time-code" required autoFocus
                  pattern="\d{6}" maxLength={6} value={codigo}
                  onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ''))}
                  className={`${CAMPO} text-center text-lg tracking-[0.5em]`} />
              </label>
              <button type="submit" disabled={loading || codigo.length !== 6} className={BOTAO}>
                {loading ? 'Entrando...' : 'Entrar'}
              </button>
              <div className="flex justify-between text-sm">
                <button type="button" onClick={voltar} className="text-slate-500 hover:underline">Trocar usuário</button>
                <button type="button" onClick={pedirCodigoOuSenha} disabled={espera > 0 || loading}
                  className="text-brand-600 hover:underline disabled:text-slate-400 disabled:no-underline">
                  {espera > 0 ? `Reenviar código (${espera}s)` : 'Reenviar código'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  )
}
