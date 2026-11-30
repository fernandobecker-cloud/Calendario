import { useState } from 'react'
import { api, salvarCredenciais } from '../auth'

export default function MinhaSenhaPage({ usuario }) {
  const [senha, setSenha] = useState('')
  const [confirma, setConfirma] = useState('')
  const [msg, setMsg] = useState(null)

  const salvar = async (e) => {
    e.preventDefault()
    if (senha !== confirma) return setMsg({ tipo: 'erro', texto: 'As senhas não conferem.' })
    try {
      await api('/api/me/senha', { method: 'PUT', body: JSON.stringify({ password: senha }) })
      salvarCredenciais(usuario.username, senha)
      setSenha('')
      setConfirma('')
      setMsg({ tipo: 'ok', texto: 'Senha alterada.' })
    } catch (err) {
      setMsg({ tipo: 'erro', texto: err.message })
    }
  }

  return (
    <form onSubmit={salvar} className="max-w-sm space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-soft">
      <h1 className="text-lg font-semibold text-slate-900">Trocar minha senha</h1>
      {msg && (
        <div className={`rounded-lg px-4 py-3 text-sm ${msg.tipo === 'ok' ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-700'}`}>{msg.texto}</div>
      )}
      <input type="password" required minLength={8} placeholder="Nova senha (mín. 8)" autoComplete="new-password" value={senha} onChange={(e) => setSenha(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
      <input type="password" required minLength={8} placeholder="Confirme a nova senha" autoComplete="new-password" value={confirma} onChange={(e) => setConfirma(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
      <button className="w-full rounded-lg bg-brand-600 py-2 text-sm font-semibold text-white hover:bg-brand-700">Salvar</button>
    </form>
  )
}
