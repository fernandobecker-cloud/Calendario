import { useCallback, useEffect, useState } from 'react'
import { api } from '../auth'

const campo = 'rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500'

export default function UsuariosPage() {
  const [usuarios, setUsuarios] = useState([])
  const [adminFixo, setAdminFixo] = useState(null)
  const [msg, setMsg] = useState(null)
  const [novo, setNovo] = useState({ username: '', password: '', role: 'user' })
  const [salvando, setSalvando] = useState(false)

  const carregar = useCallback(() => {
    api('/api/usuarios')
      .then((d) => {
        setUsuarios(d.usuarios)
        setAdminFixo(d.admin_fixo)
      })
      .catch((e) => setMsg({ tipo: 'erro', texto: e.message }))
  }, [])

  useEffect(carregar, [carregar])

  const executar = async (acao, sucesso) => {
    setSalvando(true)
    setMsg(null)
    try {
      await acao()
      setMsg({ tipo: 'ok', texto: sucesso })
      carregar()
    } catch (e) {
      setMsg({ tipo: 'erro', texto: e.message })
    } finally {
      setSalvando(false)
    }
  }

  const criar = (e) => {
    e.preventDefault()
    executar(async () => {
      await api('/api/usuarios', { method: 'POST', body: JSON.stringify(novo) })
      setNovo({ username: '', password: '', role: 'user' })
    }, `Usuário ${novo.username} criado.`)
  }

  const redefinir = (u) => {
    const senha = window.prompt(`Nova senha para ${u} (mínimo 8 caracteres):`)
    if (!senha) return
    executar(
      () => api(`/api/usuarios/${encodeURIComponent(u)}/senha`, { method: 'PUT', body: JSON.stringify({ password: senha }) }),
      `Senha de ${u} redefinida.`
    )
  }

  const remover = (u) => {
    if (!window.confirm(`Remover o usuário ${u}?`)) return
    executar(() => api(`/api/usuarios/${encodeURIComponent(u)}`, { method: 'DELETE' }), `Usuário ${u} removido.`)
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold text-slate-900">Usuários</h1>

      {msg && (
        <div className={`rounded-lg px-4 py-3 text-sm ${msg.tipo === 'ok' ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-700'}`}>
          {msg.texto}
        </div>
      )}

      <form onSubmit={criar} className="flex flex-wrap items-end gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-soft">
        <label className="flex flex-col gap-1 text-xs text-slate-600">
          Usuário
          <input required minLength={3} value={novo.username} onChange={(e) => setNovo({ ...novo, username: e.target.value })} className={campo} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-600">
          Senha (mín. 8)
          <input required minLength={8} type="password" autoComplete="new-password" value={novo.password} onChange={(e) => setNovo({ ...novo, password: e.target.value })} className={campo} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-600">
          Perfil
          <select value={novo.role} onChange={(e) => setNovo({ ...novo, role: e.target.value })} className={campo}>
            <option value="user">Usuário</option>
            <option value="admin">Admin</option>
          </select>
        </label>
        <button disabled={salvando} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">
          Criar usuário
        </button>
      </form>

      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-soft">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-3">Usuário</th>
              <th className="px-4 py-3">Perfil</th>
              <th className="px-4 py-3">Criado em</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {adminFixo && (
              <tr className="text-slate-500">
                <td className="px-4 py-3">{adminFixo}</td>
                <td className="px-4 py-3">admin (fixo)</td>
                <td className="px-4 py-3" colSpan={2}>definido nas variáveis do Render</td>
              </tr>
            )}
            {usuarios.map((u) => (
              <tr key={u.username}>
                <td className="px-4 py-3 font-medium text-slate-800">{u.username}</td>
                <td className="px-4 py-3">{u.role === 'admin' ? 'Admin' : 'Usuário'}</td>
                <td className="px-4 py-3 text-slate-500">{u.criado_em ? new Date(u.criado_em).toLocaleString('pt-BR') : '—'}</td>
                <td className="space-x-3 px-4 py-3 text-right">
                  <button onClick={() => redefinir(u.username)} disabled={salvando} className="text-xs text-brand-600 hover:underline">
                    Redefinir senha
                  </button>
                  <button onClick={() => remover(u.username)} disabled={salvando} className="text-xs text-rose-600 hover:underline">
                    Remover
                  </button>
                </td>
              </tr>
            ))}
            {!usuarios.length && (
              <tr>
                <td colSpan={4} className="px-4 py-6 text-center text-slate-500">
                  Nenhum usuário cadastrado ainda.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
