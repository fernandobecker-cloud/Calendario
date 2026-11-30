import { useState } from 'react'
import { api, limparCredenciais, salvarCredenciais } from '../auth'

export default function LoginPage({ onLogin }) {
  const [usuario, setUsuario] = useState('')
  const [senha, setSenha] = useState('')
  const [carregando, setCarregando] = useState(false)
  const [erro, setErro] = useState('')

  const entrar = async (e) => {
    e.preventDefault()
    setErro('')
    setCarregando(true)
    salvarCredenciais(usuario.trim(), senha)
    try {
      onLogin(await api('/api/me'))
    } catch (err) {
      limparCredenciais()
      setErro(err.status === 401 ? 'Usuário ou senha incorretos.' : err.message)
    } finally {
      setCarregando(false)
    }
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 text-center">
          <h1 className="text-2xl font-semibold text-slate-900">Portal Merchandising</h1>
          <p className="mt-1 text-sm text-slate-500">Acesse com suas credenciais</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-soft">
          {erro && <div className="mb-4 rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-700">{erro}</div>}
          <form onSubmit={entrar} className="space-y-4">
            <label className="flex flex-col gap-1.5 text-sm">
              <span className="font-medium text-slate-700">Usuário</span>
              <input
                required
                autoFocus
                autoComplete="username"
                value={usuario}
                onChange={(e) => setUsuario(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-50"
              />
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              <span className="font-medium text-slate-700">Senha</span>
              <input
                type="password"
                required
                autoComplete="current-password"
                value={senha}
                onChange={(e) => setSenha(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-50"
              />
            </label>
            <button
              type="submit"
              disabled={carregando}
              className="w-full rounded-lg bg-brand-600 py-2.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {carregando ? 'Entrando… (o 1º acesso do dia pode levar ~1 min)' : 'Entrar'}
            </button>
          </form>
        </div>
      </div>
    </div>
  )
}
