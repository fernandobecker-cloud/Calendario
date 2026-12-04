import { useCallback, useEffect, useState } from 'react'
import { extrairDetalheErro } from './sacUtils'

async function chamar(url, opcoes = {}) {
  const res = await fetch(url, {
    ...opcoes,
    headers: opcoes.body ? { 'Content-Type': 'application/json' } : undefined,
  })
  const payload = await res.json().catch(() => null)
  if (!res.ok) throw new Error(extrairDetalheErro(payload) || `Erro ${res.status}`)
  return payload
}

// Um perfil em edição: nome, abas liberadas e se pode editar o calendário.
function CartaoPerfil({ perfil, abas, onSalvar, onExcluir, ocupado }) {
  const [nome, setNome] = useState(perfil.nome)
  const [marcadas, setMarcadas] = useState(perfil.abas)
  const [edita, setEdita] = useState(perfil.edita_calendario)

  useEffect(() => {
    setNome(perfil.nome)
    setMarcadas(perfil.abas)
    setEdita(perfil.edita_calendario)
  }, [perfil])

  const alterado = nome.trim() !== perfil.nome || edita !== perfil.edita_calendario
    || marcadas.length !== perfil.abas.length || marcadas.some((a) => !perfil.abas.includes(a))
  const alterna = (id) => setMarcadas((m) => (m.includes(id) ? m.filter((x) => x !== id) : [...m, id]))

  return (
    <li className="rounded-xl border border-slate-200 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <input value={nome} onChange={(e) => setNome(e.target.value)} maxLength={60}
          className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-semibold text-slate-900" />
        <span className="text-xs text-slate-500">
          {perfil.usuarios} pessoa(s){perfil.login_compartilhado ? ` · login compartilhado "${perfil.login_compartilhado}"` : ''}
        </span>
      </div>
      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
        {abas.map((a) => (
          <label key={a.id} className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={marcadas.includes(a.id)} onChange={() => alterna(a.id)} />
            {a.nome}
          </label>
        ))}
      </div>
      <label className={`mt-3 flex items-center gap-2 text-sm ${marcadas.includes('calendario') ? 'text-slate-700' : 'text-slate-400'}`}>
        <input type="checkbox" checked={edita} disabled={!marcadas.includes('calendario')}
          onChange={(e) => setEdita(e.target.checked)} />
        Pode editar o calendário (criar, editar, excluir e importar campanhas; vê os briefings)
      </label>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={!alterado || ocupado || nome.trim().length < 2}
          onClick={() => onSalvar(perfil, { nome: nome.trim(), abas: marcadas, edita_calendario: edita && marcadas.includes('calendario') })}
          className="rounded-lg bg-slate-900 px-4 py-1.5 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-40">
          Salvar
        </button>
        {alterado && (
          <button type="button" onClick={() => { setNome(perfil.nome); setMarcadas(perfil.abas); setEdita(perfil.edita_calendario) }}
            className="rounded-lg border border-slate-300 px-4 py-1.5 text-sm font-semibold text-slate-600 hover:bg-slate-100">
            Desfazer
          </button>
        )}
        <button type="button" onClick={() => onExcluir(perfil)} disabled={ocupado}
          className="ml-auto rounded-lg border border-rose-200 px-4 py-1.5 text-sm font-semibold text-rose-600 hover:bg-rose-50">
          Excluir perfil
        </button>
      </div>
    </li>
  )
}

export default function PerfisPage() {
  const [dados, setDados] = useState(null)
  const [erro, setErro] = useState('')
  const [aviso, setAviso] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [novo, setNovo] = useState({ nome: '', abas: [], edita_calendario: false })

  const carregar = useCallback(async () => {
    try {
      setDados(await chamar('/api/perfis'))
    } catch (err) {
      setErro(err.message)
    }
  }, [])

  useEffect(() => {
    carregar()
  }, [carregar])

  const executar = async (fn, msg) => {
    setErro('')
    setAviso('')
    setOcupado(true)
    try {
      await fn()
      if (msg) setAviso(msg)
      await carregar()
    } catch (err) {
      setErro(err.message)
    } finally {
      setOcupado(false)
    }
  }

  const salvar = (perfil, campos) =>
    executar(() => chamar(`/api/perfis/${perfil.id}`, { method: 'PATCH', body: JSON.stringify(campos) }),
      `Perfil "${campos.nome}" salvo. Vale na próxima ação de quem usa o perfil.`)

  const excluir = (perfil) => {
    if (!window.confirm(`Excluir o perfil "${perfil.nome}"?`)) return
    executar(() => chamar(`/api/perfis/${perfil.id}`, { method: 'DELETE' }), `Perfil "${perfil.nome}" excluído.`)
  }

  const criar = (e) => {
    e.preventDefault()
    const campos = { ...novo, nome: novo.nome.trim(), edita_calendario: novo.edita_calendario && novo.abas.includes('calendario') }
    executar(async () => {
      await chamar('/api/perfis', { method: 'POST', body: JSON.stringify(campos) })
      setNovo({ nome: '', abas: [], edita_calendario: false })
    }, `Perfil "${campos.nome}" criado. Escolha-o no cadastro das pessoas em Adm → Usuários.`)
  }

  const abas = dados?.abas || []
  const alternaNovo = (id) =>
    setNovo((n) => ({ ...n, abas: n.abas.includes(id) ? n.abas.filter((x) => x !== id) : [...n.abas, id] }))

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
        <h2 className="text-lg font-semibold text-slate-900">Perfis de acesso</h2>
        <p className="mt-1 text-sm text-slate-600">
          Cada perfil define quais abas a pessoa vê e se pode editar o calendário. O <b>Admin</b> vê e edita tudo
          (inclusive Adm, Emarsys, Receita Pós-Disparo, Catálogo do Agente e Filas) e não pode ser alterado.
          O bloqueio vale também no servidor: sem a aba, os dados dela não são entregues.
        </p>
        {erro && <p className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-700">{erro}</p>}
        {aviso && <p className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">{aviso}</p>}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
        <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">Perfis</h3>
        <ul className="space-y-3">
          <li className="rounded-xl border border-slate-200 bg-slate-50 p-4">
            <p className="text-sm font-semibold text-slate-900">Admin <span className="ml-1 text-xs font-normal text-slate-500">🔒 fixo</span></p>
            <p className="mt-1 text-sm text-slate-500">Todas as abas e o Adm; edita o calendário.</p>
          </li>
          {(dados?.itens || []).map((p) => (
            <CartaoPerfil key={p.id} perfil={p} abas={abas} onSalvar={salvar} onExcluir={excluir} ocupado={ocupado} />
          ))}
        </ul>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Novo perfil</h3>
        <form onSubmit={criar} className="mt-3 space-y-3">
          <input required minLength={2} maxLength={60} value={novo.nome} placeholder="Nome do perfil (ex.: CRM, Marketing)"
            onChange={(e) => setNovo((n) => ({ ...n, nome: e.target.value }))}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 sm:max-w-sm" />
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {abas.map((a) => (
              <label key={a.id} className="flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={novo.abas.includes(a.id)} onChange={() => alternaNovo(a.id)} />
                {a.nome}
              </label>
            ))}
          </div>
          <label className={`flex items-center gap-2 text-sm ${novo.abas.includes('calendario') ? 'text-slate-700' : 'text-slate-400'}`}>
            <input type="checkbox" checked={novo.edita_calendario} disabled={!novo.abas.includes('calendario')}
              onChange={(e) => setNovo((n) => ({ ...n, edita_calendario: e.target.checked }))} />
            Pode editar o calendário
          </label>
          <button type="submit" disabled={ocupado}
            className="w-full rounded-lg bg-slate-900 px-5 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50 sm:w-auto">
            Criar perfil
          </button>
        </form>
      </section>
    </div>
  )
}
