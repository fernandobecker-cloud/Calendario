import { useCallback, useEffect, useState } from 'react'

function formatCurrency(value) {
  if (value == null || isNaN(Number(value))) return '-'
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(value))
}

function extrairDetalheErro(payload) {
  const detail = payload?.detail
  if (!detail) return ''
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) return detail.map((d) => d?.msg || JSON.stringify(d)).join('; ')
  return JSON.stringify(detail)
}

function formatarPeriodo(p) {
  const fmt = (d) => {
    const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
    return m ? `${m[3]}/${m[2]}` : d
  }
  return `${fmt(p.start_date)} a ${fmt(p.end_date)}`
}

function CelulaValor({ isAdmin, valor, onSalvar }) {
  const [editando, setEditando] = useState(false)
  const [texto, setTexto] = useState(String(valor ?? 0))
  const [salvando, setSalvando] = useState(false)

  useEffect(() => {
    setTexto(String(valor ?? 0))
  }, [valor])

  if (!isAdmin) {
    return <td className="whitespace-nowrap px-4 py-2 text-right text-sm text-slate-700">{formatCurrency(valor ?? 0)}</td>
  }

  if (!editando) {
    return (
      <td
        onClick={() => setEditando(true)}
        title="Clique para editar"
        className="cursor-pointer whitespace-nowrap px-4 py-2 text-right text-sm text-slate-700 hover:bg-slate-100"
      >
        {formatCurrency(valor ?? 0)}
      </td>
    )
  }

  const confirmar = async () => {
    setSalvando(true)
    const novoValor = Number(String(texto).replace(',', '.')) || 0
    await onSalvar(novoValor)
    setSalvando(false)
    setEditando(false)
  }

  return (
    <td className="whitespace-nowrap px-2 py-1.5 text-right">
      <input
        autoFocus
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
        onBlur={confirmar}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') setEditando(false)
        }}
        disabled={salvando}
        inputMode="decimal"
        className="w-32 rounded-md border border-indigo-300 px-2 py-1 text-right text-sm text-slate-900"
      />
    </td>
  )
}

function NovoPeriodoForm({ onCriado, onCancelar }) {
  const [nome, setNome] = useState('')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState('')

  const handleSubmit = useCallback(async (event) => {
    event.preventDefault()
    if (!nome.trim() || !start || !end) {
      setErro('Preencha nome, data inicial e data final.')
      return
    }
    setSalvando(true)
    setErro('')
    try {
      const res = await fetch('/api/open-data/npi/periodos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome: nome.trim(), start_date: start, end_date: end }),
      })
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(extrairDetalheErro(payload) || `HTTP ${res.status}`)
      onCriado()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro ao criar período.')
    } finally {
      setSalvando(false)
    }
  }, [nome, start, end, onCriado])

  return (
    <form onSubmit={handleSubmit} className="mb-4 flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
      <label className="flex flex-col gap-1 text-sm text-slate-600">
        Nome do período
        <input
          value={nome}
          onChange={(e) => setNome(e.target.value)}
          placeholder="ex: 01 a 11/09"
          className="min-w-[180px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
        />
      </label>
      <label className="flex flex-col gap-1 text-sm text-slate-600">
        Data inicial
        <input type="date" value={start} onChange={(e) => setStart(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900" />
      </label>
      <label className="flex flex-col gap-1 text-sm text-slate-600">
        Data final
        <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900" />
      </label>
      <button type="submit" disabled={salvando} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50">
        {salvando ? 'Criando...' : 'Criar período'}
      </button>
      <button type="button" onClick={onCancelar} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100">
        Cancelar
      </button>
      {erro && <p className="w-full text-xs text-rose-600">{erro}</p>}
    </form>
  )
}

// Fetch + checkbox list dos templates do Omnichat - usado tanto pelo
// "Calcular automaticamente" quanto por "Ver abertura por regional/loja"
// (os dois precisam saber quais templates contam como disparo dessa
// campanha pra classificar o canal, ver calcular_npi_canal).
function TemplateSelector({ selecionados, onToggle }) {
  const [templatesDisponiveis, setTemplatesDisponiveis] = useState([])
  const [templatesLoading, setTemplatesLoading] = useState(true)
  const [templatesErro, setTemplatesErro] = useState('')

  useEffect(() => {
    let cancelado = false
    setTemplatesLoading(true)
    setTemplatesErro('')
    fetch('/api/open-data/npi/templates-disponiveis')
      .then(async (res) => {
        const payload = await res.json().catch(() => null)
        if (!res.ok) throw new Error(extrairDetalheErro(payload) || `HTTP ${res.status}`)
        if (!cancelado) setTemplatesDisponiveis(payload?.items || [])
      })
      .catch((err) => {
        if (!cancelado) setTemplatesErro(err instanceof Error ? err.message : 'Erro ao carregar templates.')
      })
      .finally(() => {
        if (!cancelado) setTemplatesLoading(false)
      })
    return () => { cancelado = true }
  }, [])

  return (
    <div className="flex flex-col gap-1 text-sm text-slate-600">
      Templates do Omnichat que pertencem a essa campanha ({selecionados.size} selecionado{selecionados.size === 1 ? '' : 's'})
      {templatesLoading ? (
        <p className="text-xs text-slate-400">Carregando templates...</p>
      ) : templatesErro ? (
        <p className="text-xs text-rose-600">{templatesErro}</p>
      ) : templatesDisponiveis.length === 0 ? (
        <p className="text-xs text-slate-400">Nenhum template encontrado em dados_omni.</p>
      ) : (
        <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-300 bg-white">
          <table className="min-w-full text-xs">
            <tbody>
              {templatesDisponiveis.map((t, i) => (
                <tr
                  key={t.template_title}
                  onClick={() => onToggle(t.template_title)}
                  className={`cursor-pointer ${i % 2 === 0 ? 'bg-white' : 'bg-slate-50'} hover:bg-indigo-50`}
                >
                  <td className="w-8 px-2 py-1.5">
                    <input
                      type="checkbox"
                      checked={selecionados.has(t.template_title)}
                      onChange={() => onToggle(t.template_title)}
                      onClick={(e) => e.stopPropagation()}
                    />
                  </td>
                  <td className="px-2 py-1.5 font-mono text-slate-700">{t.template_title}</td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-slate-500">{t.total_entregues.toLocaleString('pt-BR')} entregues</td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-slate-500">{t.primeiro_envio} a {t.ultimo_envio}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function CalcularAutomaticoForm({ periodos, selecoes = {}, onCalculado, onCancelar }) {
  const [periodoId, setPeriodoId] = useState(periodos[0]?.id ?? '')
  const [selecionados, setSelecionados] = useState(() => new Set())
  const [janelaDias, setJanelaDias] = useState(7)
  const salva = selecoes[periodoId]

  // Ao trocar de período, já vem marcado o que foi usado no último cálculo dele.
  useEffect(() => {
    if (!salva) return
    setSelecionados(new Set(salva.template_titles))
    setJanelaDias(salva.janela_dias || 7)
  }, [periodoId]) // eslint-disable-line react-hooks/exhaustive-deps
  const [calculando, setCalculando] = useState(false)
  const [erro, setErro] = useState('')
  const [resultado, setResultado] = useState(null)

  const toggleTemplate = useCallback((titulo) => {
    setSelecionados((prev) => {
      const next = new Set(prev)
      if (next.has(titulo)) next.delete(titulo)
      else next.add(titulo)
      return next
    })
  }, [])

  const handleSubmit = useCallback(async (event) => {
    event.preventDefault()
    const templateTitles = Array.from(selecionados)
    if (!periodoId || templateTitles.length === 0) {
      setErro('Selecione o período e marque pelo menos um template.')
      return
    }
    setCalculando(true)
    setErro('')
    setResultado(null)
    try {
      const res = await fetch(`/api/open-data/npi/periodos/${periodoId}/calcular`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template_titles: templateTitles, janela_dias: Number(janelaDias) || 7 }),
      })
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(extrairDetalheErro(payload) || `HTTP ${res.status}`)
      setResultado(payload)
      onCalculado()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro ao calcular.')
    } finally {
      setCalculando(false)
    }
  }, [periodoId, selecionados, janelaDias, onCalculado])

  return (
    <form onSubmit={handleSubmit} className="mb-4 flex flex-col gap-3 rounded-xl border border-indigo-200 bg-indigo-50/50 p-4">
      <p className="text-xs text-slate-500">
        Calcula os 5 canais automaticamente via BigQuery (ponte contact_id↔telefone + disparos do Omnichat) e
        <strong> sobrescreve</strong> as células desse período - dá pra editar manualmente depois se precisar ajustar algo.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm text-slate-600">
          Período
          <select
            value={periodoId}
            onChange={(e) => setPeriodoId(e.target.value)}
            className="min-w-[180px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
          >
            {periodos.map((p) => (
              <option key={p.id} value={p.id}>{p.nome}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm text-slate-600">
          Janela (dias após o toque)
          <input
            type="number"
            min={1}
            max={30}
            value={janelaDias}
            onChange={(e) => setJanelaDias(e.target.value)}
            className="w-28 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
          />
        </label>
      </div>
      {salva && (
        <p className="text-xs text-slate-500">
          Marcadas as {salva.template_titles.length} campanhas do último cálculo deste período
          {salva.atualizado_em ? ` (${new Date(salva.atualizado_em).toLocaleString('pt-BR')})` : ''}.
        </p>
      )}
      <TemplateSelector selecionados={selecionados} onToggle={toggleTemplate} />
      <div className="flex gap-3">
        <button type="submit" disabled={calculando} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50">
          {calculando ? 'Calculando...' : 'Calcular e salvar'}
        </button>
        <button type="button" onClick={onCancelar} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100">
          Fechar
        </button>
      </div>
      {erro && <p className="text-xs text-rose-600">{erro}</p>}
      {resultado && (
        <div className="text-xs text-slate-600">
          <p className="text-emerald-700">Salvo com sucesso.</p>
          {Object.keys(resultado.outros_canais_nao_salvos || {}).length > 0 && (
            <p className="mt-1 text-amber-700">
              Atenção: apareceram canais fora dos 5 conhecidos, não salvos na tabela:{' '}
              {Object.entries(resultado.outros_canais_nao_salvos).map(([c, v]) => `${c} (${formatCurrency(v)})`).join(', ')}
            </p>
          )}
        </div>
      )}
    </form>
  )
}

const ChevronIcon = ({ open }) => (
  <svg className={`h-3.5 w-3.5 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`}
    viewBox="0 0 20 20" fill="currentColor">
    <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clipRule="evenodd" />
  </svg>
)

// Abertura por regional/loja - mesmo cruzamento order_id x vendas_iplace e
// o mesmo layout colapsável já usados em "Canal da Receita Atribuída"
// (Resultado Geral), via /api/open-data/npi/periodos/{id}/regional.
function RegionalBreakdown({ data }) {
  const [expandedRegionals, setExpandedRegionals] = useState(new Set())

  const toggleRegional = useCallback((r) => {
    setExpandedRegionals((prev) => {
      const next = new Set(prev)
      if (next.has(r)) next.delete(r)
      else next.add(r)
      return next
    })
  }, [])

  const regionais = data?.regionais ?? []
  if (regionais.length === 0) {
    return <p className="text-sm text-slate-500">Nenhum pedido cruzado com vendas_iplace nesse período.</p>
  }
  const maxRegReceita = regionais[0]?.receita || 1

  const unidadesNegocio = data?.unidade_negocio ?? []
  const maxUnidadeReceita = Math.max(...unidadesNegocio.map((u) => u.receita || 0), 1)

  return (
    <div>
      <p className="mb-3 text-xs text-slate-400">
        {data.total_cruzado.toLocaleString('pt-BR')} de {data.total_orders.toLocaleString('pt-BR')} pedidos com receita
        atribuída cruzados com vendas_iplace - o restante aparece em "Outros".
      </p>

      {unidadesNegocio.length > 0 && (
        <div className="mb-4">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Por unidade de negócio</h3>
          <div className="grid gap-2 sm:grid-cols-3">
            {unidadesNegocio.map((u) => (
              <div key={u.unidade_negocio} className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-600">{u.unidade_negocio}</span>
                  <span className="text-sm font-bold text-slate-900">{formatCurrency(u.receita)}</span>
                </div>
                <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-slate-200">
                  <div className="h-full rounded-full bg-sky-500" style={{ width: `${(u.receita / maxUnidadeReceita) * 100}%` }} />
                </div>
                <p className="mt-1 text-[11px] text-slate-400">{u.linhas.toLocaleString('pt-BR')} pedidos</p>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-2">
        {regionais.map((reg) => (
          <div key={reg.regional} className="overflow-hidden rounded-lg border border-slate-200 bg-white">
            <button
              type="button"
              onClick={() => toggleRegional(reg.regional)}
              className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-slate-50"
            >
              <div className="min-w-0 flex-1">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-sm font-semibold text-slate-700">{reg.regional}</span>
                  <div className="flex items-center gap-4">
                    <span className="text-xs text-slate-400">{reg.linhas.toLocaleString('pt-BR')} pedidos</span>
                    <span className="text-sm font-bold text-slate-900">{formatCurrency(reg.receita)}</span>
                    <ChevronIcon open={expandedRegionals.has(reg.regional)} />
                  </div>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div className="h-full rounded-full bg-indigo-400" style={{ width: `${(reg.receita / maxRegReceita) * 100}%` }} />
                </div>
              </div>
            </button>
            {expandedRegionals.has(reg.regional) && reg.lojas.length > 0 && (
              <div className="divide-y divide-slate-50 border-t border-slate-100 bg-slate-50">
                {reg.lojas.map((f) => {
                  const maxLojaReceita = reg.lojas[0]?.receita || 1
                  return (
                    <div key={f.codigo_filial} className="flex items-center gap-3 px-6 py-2 text-xs">
                      <span className="w-16 shrink-0 font-semibold text-slate-600">
                        LJ{String(f.codigo_filial).padStart(3, '0')}
                      </span>
                      <span className="flex-1 truncate text-slate-500">
                        {f.nome}
                        {f.unidade_negocio && (
                          <span className="ml-2 rounded-full bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                            {f.unidade_negocio}
                          </span>
                        )}
                      </span>
                      <div className="w-24 flex-shrink-0">
                        <div className="h-1 overflow-hidden rounded-full bg-slate-200">
                          <div className="h-full rounded-full bg-indigo-300" style={{ width: `${((f.receita || 0) / maxLojaReceita) * 100}%` }} />
                        </div>
                      </div>
                      <span className="w-10 text-right text-slate-400">{f.linhas}p</span>
                      <span className="w-28 text-right font-semibold text-slate-700">{formatCurrency(f.receita)}</span>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

function VerRegionalForm({ periodos, onFechar }) {
  const [periodoId, setPeriodoId] = useState(periodos[0]?.id ?? '')
  const [selecionados, setSelecionados] = useState(() => new Set())
  const [janelaDias, setJanelaDias] = useState(7)
  const [carregando, setCarregando] = useState(false)
  const [erro, setErro] = useState('')
  const [resultado, setResultado] = useState(null)

  const toggleTemplate = useCallback((titulo) => {
    setSelecionados((prev) => {
      const next = new Set(prev)
      if (next.has(titulo)) next.delete(titulo)
      else next.add(titulo)
      return next
    })
  }, [])

  const handleSubmit = useCallback(async (event) => {
    event.preventDefault()
    const templateTitles = Array.from(selecionados)
    if (!periodoId || templateTitles.length === 0) {
      setErro('Selecione o período e marque pelo menos um template.')
      return
    }
    setCarregando(true)
    setErro('')
    setResultado(null)
    try {
      const res = await fetch(`/api/open-data/npi/periodos/${periodoId}/regional`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template_titles: templateTitles, janela_dias: Number(janelaDias) || 7 }),
      })
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(extrairDetalheErro(payload) || `HTTP ${res.status}`)
      setResultado(payload)
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro ao carregar abertura regional.')
    } finally {
      setCarregando(false)
    }
  }, [periodoId, selecionados, janelaDias])

  return (
    <form onSubmit={handleSubmit} className="mb-4 flex flex-col gap-3 rounded-xl border border-sky-200 bg-sky-50/50 p-4">
      <p className="text-xs text-slate-500">
        Abertura da receita atribuída (todos os canais, exceto "Sem atribuição") por regional e por loja - mesmo
        cruzamento por número de pedido (vendas_iplace) usado no Resultado Geral. Use os mesmos templates do cálculo
        desse período, pra bater com os valores já salvos.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm text-slate-600">
          Período
          <select
            value={periodoId}
            onChange={(e) => setPeriodoId(e.target.value)}
            className="min-w-[180px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
          >
            {periodos.map((p) => (
              <option key={p.id} value={p.id}>{p.nome}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm text-slate-600">
          Janela (dias após o toque)
          <input
            type="number"
            min={1}
            max={30}
            value={janelaDias}
            onChange={(e) => setJanelaDias(e.target.value)}
            className="w-28 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
          />
        </label>
      </div>
      <TemplateSelector selecionados={selecionados} onToggle={toggleTemplate} />
      <div className="flex gap-3">
        <button type="submit" disabled={carregando} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50">
          {carregando ? 'Calculando...' : 'Ver abertura'}
        </button>
        <button type="button" onClick={onFechar} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100">
          Fechar
        </button>
      </div>
      {erro && <p className="text-xs text-rose-600">{erro}</p>}
      {resultado && (
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <RegionalBreakdown data={resultado} />
        </div>
      )}
    </form>
  )
}

// Colunas A..AB da aba CRM do "FY26 Report Campaign Template" da Apple, na
// ordem do template: [titulo, campo na linha do backend, formato].
const COLUNAS_RELATORIO_APPLE = [
  ['Parceiro', 'A_parceiro', 'texto'],
  ['Data de disparo', 'B_data_disparo', 'data'],
  ['Audiência', 'C_audiencia', 'texto'],
  ['Texto / Assunto', 'D_texto_assunto', 'texto'],
  ['Asset', 'E_asset', 'texto'],
  ['Destino', 'F_destino', 'texto'],
  ['Sistema operacional', 'G_sistema_operacional', 'texto'],
  ['Formato', 'H_formato', 'texto'],
  ['Tamanho da audiência', 'I_tamanho_audiencia', 'inteiro'],
  ['Envios', 'J_envios', 'inteiro'],
  ['Entregues', 'K_entregues', 'inteiro'],
  ['Bounce rate', 'L_bounce', 'pct'],
  ['Aberturas', 'M_aberturas', 'inteiro'],
  ['Open rate', 'N_open_rate', 'pct'],
  ['Cliques', 'O_cliques', 'inteiro'],
  ['CTR', 'P_ctr', 'pct'],
  ['Opt-out', 'Q_optout', 'pct'],
  ['Leads gerados', 'R_leads', 'inteiro'],
  ['Unidades Apple', 'S_unidades_apple', 'inteiro'],
  ['Apple Revenue', 'T_receita_apple', 'decimal'],
  ['Unidades não Apple', 'U_unidades_nao_apple', 'inteiro'],
  ['Revenue não Apple', 'V_receita_nao_apple', 'decimal'],
  ['CPM', 'W_cpm', 'decimal'],
  ['CPC', 'X_cpc', 'decimal'],
  ['CPA', 'Y_cpa', 'decimal'],
  ['ROAS', 'Z_roas', 'decimal'],
  ['Investimento', 'AA_investimento', 'decimal'],
  ['Contexto', 'AB_contexto', 'texto'],
]

function formatarCelulaCsv(valor, formato) {
  if (valor == null || valor === '') return ''
  if (formato === 'data') {
    const m = String(valor).match(/^(\d{4})-(\d{2})-(\d{2})/)
    return m ? `${m[3]}/${m[2]}/${m[1]}` : String(valor)
  }
  if (formato === 'inteiro') return String(Math.round(Number(valor)))
  if (formato === 'decimal') return Number(valor).toFixed(2).replace('.', ',')
  if (formato === 'pct') return `${(Number(valor) * 100).toFixed(2).replace('.', ',')}%`
  const texto = String(valor)
  return /[;"\n]/.test(texto) ? `"${texto.replace(/"/g, '""')}"` : texto
}

// CSV com ";" e virgula decimal - mesmo formato do template que o usuario
// recebe, abre direto no Excel em pt-BR. BOM pra acentuacao.
function baixarCsvRelatorioApple(linhas, inicio, fim) {
  const cabecalho = COLUNAS_RELATORIO_APPLE.map(([titulo]) => titulo).join(';')
  const corpo = linhas.map((l) => COLUNAS_RELATORIO_APPLE.map(([, campo, fmt]) => formatarCelulaCsv(l[campo], fmt)).join(';'))
  const blob = new Blob(['﻿' + [cabecalho, ...corpo].join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `relatorio-apple-crm_${inicio}_a_${fim}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

function RelatorioAppleForm({ periodos, onFechar }) {
  const [periodoIds, setPeriodoIds] = useState(() => new Set(periodos.map((p) => p.id)))
  const [selecionados, setSelecionados] = useState(() => new Set())
  const [janelaDias, setJanelaDias] = useState(7)
  const [gerando, setGerando] = useState(false)
  const [erro, setErro] = useState('')
  const [resultado, setResultado] = useState(null)

  const togglePeriodo = (id) => setPeriodoIds((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  const toggleTemplate = (titulo) => setSelecionados((prev) => {
    const next = new Set(prev)
    if (next.has(titulo)) next.delete(titulo)
    else next.add(titulo)
    return next
  })

  const gerar = async (e) => {
    e.preventDefault()
    setGerando(true)
    setErro('')
    setResultado(null)
    try {
      const res = await fetch('/api/relatorio-apple/npi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ periodo_ids: [...periodoIds], template_titles: [...selecionados], janela_dias: janelaDias }),
      })
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(extrairDetalheErro(payload) || `HTTP ${res.status}`)
      setResultado(payload)
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro ao gerar o relatório.')
    } finally {
      setGerando(false)
    }
  }

  const comparacao = Object.entries(resultado?.comparacao_npi ?? {})
  const tudoConfere = comparacao.every(([, c]) => c.confere)

  return (
    <form onSubmit={gerar} className="mb-4 flex flex-col gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
      <p className="text-sm font-semibold text-slate-700">Relatório Apple (aba CRM) - uma linha por disparo, receita igual à desta tabela</p>
      <div className="flex flex-wrap gap-3 text-sm text-slate-600">
        {periodos.map((p) => (
          <label key={p.id} className="flex items-center gap-1.5">
            <input type="checkbox" checked={periodoIds.has(p.id)} onChange={() => togglePeriodo(p.id)} />
            {p.nome} <span className="text-slate-400">({formatarPeriodo(p)})</span>
          </label>
        ))}
      </div>
      <TemplateSelector selecionados={selecionados} onToggle={toggleTemplate} />
      <label className="flex items-center gap-2 text-sm text-slate-600">
        Janela de atribuição (dias)
        <input
          type="number"
          min={1}
          max={30}
          value={janelaDias}
          onChange={(e) => setJanelaDias(Number(e.target.value) || 7)}
          className="w-20 rounded-lg border border-slate-300 px-2 py-1"
        />
      </label>
      <p className="text-xs text-slate-500">
        Receita igual à desta tabela: disparos feitos no período, com venda em até {janelaDias} dias depois do disparo (mesmo que caia no mês seguinte). Use os mesmos templates e janela do "Calcular automaticamente".
      </p>
      <div className="flex gap-2">
        <button type="submit" disabled={gerando || periodoIds.size === 0} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50">
          {gerando ? 'Gerando (pode levar 1-2 min)...' : 'Gerar relatório'}
        </button>
        <button type="button" onClick={onFechar} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100">
          Fechar
        </button>
      </div>
      {erro && <p className="text-xs text-rose-600">{erro}</p>}
      {resultado && (
        <div className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-white p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold text-slate-700">{resultado.linhas.length} disparos</p>
            <button
              type="button"
              onClick={() => baixarCsvRelatorioApple(resultado.linhas, resultado.inicio, resultado.fim)}
              className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              Baixar CSV (colunas do template)
            </button>
          </div>
          <p className={`text-xs font-semibold ${tudoConfere ? 'text-emerald-700' : 'text-rose-700'}`}>
            {tudoConfere
              ? '✓ Receita por canal bate com a tabela de NPI'
              : '✗ Receita diferente da tabela de NPI - recalcule os períodos ("Calcular automaticamente") com os mesmos templates e janela'}
          </p>
          <ul className="text-xs text-slate-600">
            {comparacao.map(([canal, c]) => (
              <li key={canal}>{c.confere ? '✓' : '✗'} {canal}: relatório {formatCurrency(c.relatorio)} / tabela NPI {formatCurrency(c.aba_npi)}</li>
            ))}
          </ul>
          <div className="max-h-80 overflow-auto">
            <table className="min-w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-left text-slate-500">
                  <th className="px-2 py-1">Data</th>
                  <th className="px-2 py-1">Formato</th>
                  <th className="px-2 py-1">Campanha</th>
                  <th className="px-2 py-1 text-right">Envios</th>
                  <th className="px-2 py-1 text-right">Apple Revenue</th>
                  <th className="px-2 py-1 text-right">Não Apple</th>
                  <th className="px-2 py-1 text-right">Investimento</th>
                  <th className="px-2 py-1 text-right">ROAS</th>
                </tr>
              </thead>
              <tbody>
                {resultado.linhas.map((l) => (
                  <tr key={`${l.canal}-${l.disparo_id}`} className="border-b border-slate-100">
                    <td className="whitespace-nowrap px-2 py-1">{formatarCelulaCsv(l.B_data_disparo, 'data')}</td>
                    <td className="px-2 py-1">{l.H_formato}</td>
                    <td className="px-2 py-1">{l.nome_campanha}</td>
                    <td className="px-2 py-1 text-right">{l.J_envios?.toLocaleString('pt-BR') ?? '-'}</td>
                    <td className="px-2 py-1 text-right">{formatCurrency(l.T_receita_apple)}</td>
                    <td className="px-2 py-1 text-right">{formatCurrency(l.V_receita_nao_apple)}</td>
                    <td className="px-2 py-1 text-right">{formatCurrency(l.AA_investimento)}</td>
                    <td className="px-2 py-1 text-right">{l.Z_roas != null ? l.Z_roas.toFixed(1).replace('.', ',') : '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </form>
  )
}

// Migracao temporaria Sheets -> BigQuery (POST /migrar-para-bigquery). So
// aparece enquanto o backend ainda roda com NPI_STORAGE=sheets - depois da
// troca no Render o endpoint passa a recusar e o botao some.
function MigrarBigQuery() {
  const [migrando, setMigrando] = useState(false)
  const [erro, setErro] = useState('')
  const [resultado, setResultado] = useState(null)

  const migrar = async () => {
    if (!window.confirm('Copiar os períodos e valores da planilha para o BigQuery? O que já estiver nas tabelas do BigQuery será substituído.')) return
    setMigrando(true)
    setErro('')
    setResultado(null)
    try {
      const res = await fetch('/api/open-data/npi/migrar-para-bigquery', { method: 'POST' })
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(extrairDetalheErro(payload) || `HTTP ${res.status}`)
      setResultado(payload)
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro ao migrar para o BigQuery.')
    } finally {
      setMigrando(false)
    }
  }

  return (
    <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-amber-800">Migração: os dados desta tela ainda estão no Google Sheets.</p>
        <button
          onClick={migrar}
          disabled={migrando}
          className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
        >
          {migrando ? 'Migrando...' : 'Migrar para BigQuery'}
        </button>
      </div>
      {erro && <p className="mt-2 text-xs text-rose-600">{erro}</p>}
      {resultado && (
        <div className="mt-3 text-xs text-slate-700">
          <p className={`font-semibold ${resultado.confere ? 'text-emerald-700' : 'text-rose-700'}`}>
            {resultado.confere
              ? '✓ Conferido: planilha e BigQuery batem. Agora configure NPI_STORAGE=bigquery no Render.'
              : '✗ Os números não bateram - não troque o NPI_STORAGE ainda.'}
          </p>
          <p className="mt-1">
            Planilha: {resultado.planilha.periodos} períodos, {resultado.planilha.valores} valores, {formatCurrency(resultado.planilha.soma_receita)}
          </p>
          <p>
            BigQuery: {resultado.bigquery.periodos} períodos, {resultado.bigquery.valores} valores, {formatCurrency(resultado.bigquery.soma_receita)}
          </p>
        </div>
      )}
    </div>
  )
}

// Fontes do WhatsApp Omnichat na apuração: os status de campanha chegam sozinhos pelo
// webhook da Omnichat; a base de celulares da Emarsys (liga o telefone ao contato) é
// subida aqui e substitui a anterior.
function FontesOmni() {
  const [dados, setDados] = useState(null)
  const [erro, setErro] = useState('')
  const [msg, setMsg] = useState('')
  const [enviando, setEnviando] = useState(false)

  const carregar = useCallback(async () => {
    try {
      const res = await fetch('/api/open-data/npi/fontes-omni')
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(extrairDetalheErro(payload) || `Erro ${res.status}`)
      setDados(payload)
      setErro('')
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Falhou.')
    }
  }, [])

  useEffect(() => { carregar() }, [carregar])

  const enviarArquivo = async (evento, url, mensagem) => {
    const arquivo = evento.target.files?.[0]
    evento.target.value = ''
    if (!arquivo) return
    setEnviando(true)
    setErro('')
    setMsg('')
    try {
      const sep = url.includes('?') ? '&' : '?'
      const res = await fetch(`${url}${sep}arquivo=${encodeURIComponent(arquivo.name)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/csv' },
        body: arquivo,
      })
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(extrairDetalheErro(payload) || `Erro ${res.status}`)
      setMsg(mensagem(payload))
      carregar()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Falhou.')
    } finally {
      setEnviando(false)
    }
  }

  const n = (v) => Number(v || 0).toLocaleString('pt-BR')
  const dia = (iso) => (iso || '').split('-').reverse().join('/')
  const subir = (evento) => enviarArquivo(evento, '/api/open-data/npi/ponte-emarsys', (p) =>
    `Base carregada: ${n(p.com_celular)} contatos com celular (de ${n(p.contatos)} no arquivo).`)
  const subirOmni = (evento) => enviarArquivo(evento, '/api/open-data/npi/envios-omni', (p) =>
    `Exportação carregada: ${n(p.gravadas)} envios (${n(p.entregues)} entregues) de ${n(p.templates)} templates, `
    + `de ${dia(p.de)} a ${dia(p.ate)}.${p.ignoradas ? ` ${n(p.ignoradas)} linhas sem telefone, template ou data ficaram de fora.` : ''}`)

  const ponte = dados?.ponte
  const status = dados?.status_7d || []
  return (
    <section className="mb-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Fontes do WhatsApp Omnichat</h2>
      <div className="mt-3 grid gap-4 md:grid-cols-2">
        <div className="text-sm text-slate-700">
          <p className="font-semibold">Envios das campanhas (automático, webhook da Omnichat)</p>
          {status.length === 0 ? (
            <p className="mt-1 text-slate-500">Nada recebido nos últimos 7 dias. Enquanto isso, vale a carga manual antiga.</p>
          ) : (
            <ul className="mt-1 space-y-0.5 text-xs">
              {status.map((d) => (
                <li key={d.dia}>
                  <span className="font-medium">{d.dia.split('-').reverse().join('/')}</span>:{' '}
                  {d.avisos.toLocaleString('pt-BR')} avisos · {d.telefones.toLocaleString('pt-BR')} telefones
                  {d.sem_template ? <span className="text-amber-700"> · {d.sem_template.toLocaleString('pt-BR')} sem template</span> : null}
                  {d.templates ? <span className="block text-slate-400">{d.templates}</span> : null}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 font-semibold">Envios antigos (exportação manual da Omnichat)</p>
          <p className="mt-1 text-xs text-slate-500">
            Para os disparos de antes do webhook. CSV com telefone (phone), template (template_title), data do envio
            (campaign_message_created_at) e entregue (delivered) ou status. Soma às cargas anteriores; subir o mesmo
            período de novo não conta em dobro.
          </p>
          {(dados?.manual || []).length > 0 && (
            <ul className="mt-1 space-y-0.5 text-xs">
              {dados.manual.map((m) => (
                <li key={`${m.arquivo}-${m.carregado_em}`}>
                  <span className="font-medium">{m.arquivo}</span>: {n(m.linhas)} envios, {dia(m.de)} a {dia(m.ate)}
                  <span className="text-slate-400"> · {new Date(m.carregado_em).toLocaleString('pt-BR')}{m.por ? ` por ${m.por}` : ''}</span>
                </li>
              ))}
            </ul>
          )}
          <label className={`mt-2 inline-block cursor-pointer rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 ${enviando ? 'pointer-events-none opacity-50' : ''}`}>
            {enviando ? 'Carregando... (pode levar alguns minutos)' : 'Subir exportação da Omnichat (CSV)'}
            <input type="file" accept=".csv,text/csv" className="hidden" onChange={subirOmni} disabled={enviando} />
          </label>
        </div>
        <div className="text-sm text-slate-700">
          <p className="font-semibold">Base de celulares da Emarsys</p>
          <p className="mt-1 text-xs text-slate-500">
            {ponte
              ? `${Number(ponte.linhas).toLocaleString('pt-BR')} contatos, carregada em ${new Date(ponte.carregado_em).toLocaleString('pt-BR')}${ponte.por ? ` por ${ponte.por}` : ''}.`
              : 'Ainda não carregada aqui (vale a carga manual antiga).'}
            {' '}CSV exportado da Emarsys com o id do contato (user_id) e o Número do celular. Substitui a base anterior.
          </p>
          <label className={`mt-2 inline-block cursor-pointer rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 ${enviando ? 'pointer-events-none opacity-50' : ''}`}>
            {enviando ? 'Carregando... (pode levar alguns minutos)' : 'Subir base da Emarsys (CSV)'}
            <input type="file" accept=".csv,text/csv" className="hidden" onChange={subir} disabled={enviando} />
          </label>
        </div>
      </div>
      {msg && <p className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{msg}</p>}
      {erro && <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{erro}</p>}
    </section>
  )
}

export default function ResultadosNpiPage({ currentRole }) {
  const [dados, setDados] = useState(null)
  const [loading, setLoading] = useState(true)
  const [erro, setErro] = useState('')
  const [mostrarNovoPeriodo, setMostrarNovoPeriodo] = useState(false)
  const [mostrarCalcular, setMostrarCalcular] = useState(false)
  const [mostrarRegional, setMostrarRegional] = useState(false)
  const [mostrarRelatorioApple, setMostrarRelatorioApple] = useState(false)
  const [selecoes, setSelecoes] = useState({})
  const [atualizando, setAtualizando] = useState('')
  const [msgAtualizar, setMsgAtualizar] = useState('')
  const [mostrarAtualizar, setMostrarAtualizar] = useState(false)
  const [paraAtualizar, setParaAtualizar] = useState(() => new Set())

  const isAdmin = currentRole === 'admin'

  // Campanhas e janela do último "Calcular automaticamente" de cada período.
  const carregarSelecoes = useCallback(async () => {
    if (!isAdmin) return
    try {
      const res = await fetch('/api/open-data/npi/periodos/selecoes')
      const payload = await res.json().catch(() => null)
      if (res.ok) setSelecoes(payload?.selecoes || {})
    } catch {
      // sem as seleções, o botão Atualizar só não aparece
    }
  }, [isAdmin])

  useEffect(() => { carregarSelecoes() }, [carregarSelecoes])

  const carregar = useCallback(async () => {
    setLoading(true)
    setErro('')
    try {
      const res = await fetch('/api/open-data/npi/resultados')
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(extrairDetalheErro(payload) || `HTTP ${res.status}`)
      setDados(payload)
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro ao carregar resultados NPI.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    carregar()
  }, [carregar])

  const handleSalvarValor = useCallback(async (periodoId, canal, receita) => {
    try {
      const res = await fetch('/api/open-data/npi/valores', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ periodo_id: periodoId, canal, receita }),
      })
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(extrairDetalheErro(payload) || `HTTP ${res.status}`)
      await carregar()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro ao salvar valor.')
    }
  }, [carregar])

  const handleRemoverPeriodo = useCallback(async (periodoId) => {
    if (!window.confirm('Remover este período e todos os valores lançados nele?')) return
    try {
      const res = await fetch(`/api/open-data/npi/periodos/${periodoId}`, { method: 'DELETE' })
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(extrairDetalheErro(payload) || `HTTP ${res.status}`)
      await carregar()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro ao remover período.')
    }
  }, [carregar])

  const periodosComSelecao = (dados?.periodos ?? []).filter((p) => selecoes[p.id]?.template_titles?.length)

  // Período "aberto": as vendas da janela depois do fim ainda podem chegar. Fechado
  // (ex.: setembro) vem desmarcado, para não mexer num número já fechado.
  const aberto = (p) => {
    const fim = new Date(`${String(p.end_date).slice(0, 10)}T23:59:59`)
    fim.setDate(fim.getDate() + (selecoes[p.id]?.janela_dias || 7) + 3)  // +3: atraso da Emarsys
    return fim >= new Date()
  }
  const abrirAtualizar = () => {
    setParaAtualizar(new Set(periodosComSelecao.filter(aberto).map((p) => p.id)))
    setMsgAtualizar('')
    setMostrarAtualizar(true)
  }
  const alternarAtualizar = (id) => setParaAtualizar((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  // Recalcula, um de cada vez, os períodos marcados (com as campanhas salvas de cada um).
  const atualizarTudo = async () => {
    const escolhidos = periodosComSelecao.filter((p) => paraAtualizar.has(p.id))
    if (!escolhidos.length) return
    setMsgAtualizar('')
    setErro('')
    let feitos = 0
    try {
      for (const [i, p] of escolhidos.entries()) {
        setAtualizando(`Atualizando ${p.nome} (${i + 1} de ${escolhidos.length})...`)
        const s = selecoes[p.id]
        const res = await fetch(`/api/open-data/npi/periodos/${p.id}/calcular`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ template_titles: s.template_titles, janela_dias: s.janela_dias || 7 }),
        })
        const payload = await res.json().catch(() => null)
        if (!res.ok) throw new Error(`${p.nome}: ${extrairDetalheErro(payload) || `HTTP ${res.status}`}`)
        feitos += 1
      }
      setMsgAtualizar(`${feitos} período(s) atualizado(s) às ${new Date().toLocaleTimeString('pt-BR')}.`)
      setMostrarAtualizar(false)
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro ao atualizar.')
    } finally {
      setAtualizando('')
      await carregar()
      carregarSelecoes()
    }
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-7xl px-4 py-8 md:px-6 lg:px-8">
        <p className="text-sm text-slate-500">Carregando...</p>
      </div>
    )
  }

  const canais = dados?.canais ?? []
  const periodos = dados?.periodos ?? []
  const valores = dados?.valores ?? {}

  const valorCelula = (periodoId, canal) => Number(valores?.[periodoId]?.[canal] ?? 0)
  const totalPeriodo = (periodoId) => canais.reduce((s, c) => s + valorCelula(periodoId, c.key), 0)
  const totalCanal = (canal) => periodos.reduce((s, p) => s + valorCelula(p.id, canal), 0)
  const totalGeral = periodos.reduce((s, p) => s + totalPeriodo(p.id), 0)

  // Receita atribuída = todos os canais MENOS "Sem atribuição" (o gap que a
  // Emarsys nao credita a ninguem) - mostra quanto realmente tem canal
  // identificado, separado do total bruto (que inclui o "sem atribuição").
  const canaisAtribuidos = canais.filter((c) => c.key !== 'sem_atribuicao')
  const totalAtribuidoPeriodo = (periodoId) => canaisAtribuidos.reduce((s, c) => s + valorCelula(periodoId, c.key), 0)
  const totalAtribuidoGeral = periodos.reduce((s, p) => s + totalAtribuidoPeriodo(p.id), 0)

  return (
    <div className="mx-auto max-w-7xl px-3 py-4 sm:px-4 md:px-6 md:py-8 lg:px-8">
      <section className="mb-6 rounded-2xl bg-gradient-to-r from-indigo-600 to-violet-500 p-5 text-white shadow-soft md:p-8">
        <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">Resultados NPI</h1>
        <p className="mt-2 text-sm text-indigo-100 md:text-base">
          Receita por canal dos disparos de cada período, com vendas em até 7 dias depois do disparo (mesmo que caiam no mês seguinte).
        </p>
      </section>

      {erro && <p className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-700">{erro}</p>}

      {isAdmin && dados?.storage === 'sheets' && <MigrarBigQuery />}

      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-soft md:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Receita por canal e período</h2>
          <div className="flex flex-wrap gap-2">
            {isAdmin && !mostrarNovoPeriodo && (
              <button
                onClick={() => setMostrarNovoPeriodo(true)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                + Adicionar período
              </button>
            )}
            {isAdmin && periodosComSelecao.length > 0 && !mostrarAtualizar && (
              <button
                onClick={abrirAtualizar}
                disabled={!!atualizando}
                title="Recalcula os períodos escolhidos com as campanhas do último cálculo de cada um"
                className="rounded-lg border border-slate-900 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
              >
                {atualizando ? 'Atualizando...' : '↻ Atualizar'}
              </button>
            )}
            {isAdmin && !mostrarCalcular && periodos.length > 0 && (
              <button
                onClick={() => setMostrarCalcular(true)}
                className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
              >
                ⟳ Calcular automaticamente
              </button>
            )}
            {!mostrarRegional && periodos.length > 0 && (
              <button
                onClick={() => setMostrarRegional(true)}
                className="rounded-lg border border-sky-300 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-700 hover:bg-sky-100"
              >
                📊 Ver abertura por regional/loja
              </button>
            )}
            {isAdmin && !mostrarRelatorioApple && periodos.length > 0 && (
              <button
                onClick={() => setMostrarRelatorioApple(true)}
                className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
              >
                📄 Relatório Apple
              </button>
            )}
          </div>
        </div>

        {mostrarAtualizar && (
          <div className="mb-4 flex flex-col gap-3 rounded-xl border border-slate-300 bg-slate-50 p-4">
            <p className="text-xs text-slate-500">
              Recalcula os períodos marcados com as campanhas e a janela do último cálculo de cada um, e
              <strong> sobrescreve</strong> os valores deles. Os períodos já fechados vêm desmarcados.
            </p>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {periodosComSelecao.map((p) => (
                <label key={p.id} className="flex items-center gap-2 text-sm text-slate-700">
                  <input type="checkbox" checked={paraAtualizar.has(p.id)} onChange={() => alternarAtualizar(p.id)}
                    disabled={!!atualizando} />
                  <span>
                    {p.nome} <span className="text-slate-400">({formatarPeriodo(p)})</span>
                    <span className="block text-xs text-slate-400">
                      {selecoes[p.id].template_titles.length} campanhas · janela {selecoes[p.id].janela_dias} dias
                      {aberto(p) ? '' : ' · fechado'}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            <div className="flex gap-3">
              <button type="button" onClick={atualizarTudo} disabled={!!atualizando || paraAtualizar.size === 0}
                className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50">
                {atualizando ? 'Atualizando...' : `Atualizar ${paraAtualizar.size} período(s)`}
              </button>
              <button type="button" onClick={() => setMostrarAtualizar(false)} disabled={!!atualizando}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100 disabled:opacity-50">
                Fechar
              </button>
            </div>
          </div>
        )}

        {(atualizando || msgAtualizar) && (
          <p className={`mb-3 rounded-lg px-3 py-2 text-xs ${atualizando ? 'bg-indigo-50 text-indigo-700' : 'bg-emerald-50 text-emerald-700'}`}>
            {atualizando || msgAtualizar}
          </p>
        )}

        {mostrarNovoPeriodo && (
          <NovoPeriodoForm
            onCriado={() => { setMostrarNovoPeriodo(false); carregar() }}
            onCancelar={() => setMostrarNovoPeriodo(false)}
          />
        )}

        {mostrarCalcular && (
          <CalcularAutomaticoForm
            periodos={periodos}
            selecoes={selecoes}
            onCalculado={() => { carregar(); carregarSelecoes() }}
            onCancelar={() => setMostrarCalcular(false)}
          />
        )}

        {mostrarRelatorioApple && (
          <RelatorioAppleForm
            periodos={periodos}
            onFechar={() => setMostrarRelatorioApple(false)}
          />
        )}

        {mostrarRegional && (
          <VerRegionalForm
            periodos={periodos}
            onFechar={() => setMostrarRegional(false)}
          />
        )}

        {periodos.length === 0 ? (
          <p className="text-sm text-slate-500">
            Nenhum período cadastrado ainda. {isAdmin ? 'Clique em "Adicionar período" para começar.' : ''}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <th className="sticky left-0 z-10 bg-white px-4 py-2">Canal</th>
                  {periodos.map((p) => (
                    <th key={p.id} className="px-4 py-2 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <span>
                          {p.nome}
                          <span className="block font-normal normal-case text-slate-400">{formatarPeriodo(p)}</span>
                        </span>
                        {isAdmin && (
                          <button
                            onClick={() => handleRemoverPeriodo(p.id)}
                            title="Remover período"
                            className="rounded p-0.5 text-slate-300 hover:bg-rose-50 hover:text-rose-600"
                          >
                            ×
                          </button>
                        )}
                      </div>
                    </th>
                  ))}
                  <th className="px-4 py-2 text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {canais.map((c, i) => (
                  <tr key={c.key} className={i % 2 === 0 ? 'bg-white' : 'bg-slate-50'}>
                    <td className={`sticky left-0 z-10 whitespace-nowrap px-4 py-2 text-sm font-medium text-slate-700 ${i % 2 === 0 ? 'bg-white' : 'bg-slate-50'}`}>{c.label}</td>
                    {periodos.map((p) => (
                      <CelulaValor
                        key={p.id}
                        isAdmin={isAdmin}
                        valor={valorCelula(p.id, c.key)}
                        onSalvar={(novoValor) => handleSalvarValor(p.id, c.key, novoValor)}
                      />
                    ))}
                    <td className="whitespace-nowrap px-4 py-2 text-right text-sm font-semibold text-slate-900">
                      {formatCurrency(totalCanal(c.key))}
                    </td>
                  </tr>
                ))}
                <tr className="border-t border-slate-200 bg-emerald-50/60 font-semibold">
                  <td className="sticky left-0 z-10 whitespace-nowrap bg-emerald-50 px-4 py-2 text-sm text-emerald-800">Total de receita atribuída</td>
                  {periodos.map((p) => (
                    <td key={p.id} className="whitespace-nowrap px-4 py-2 text-right text-sm text-emerald-800">
                      {formatCurrency(totalAtribuidoPeriodo(p.id))}
                    </td>
                  ))}
                  <td className="whitespace-nowrap px-4 py-2 text-right text-sm text-emerald-800">
                    {formatCurrency(totalAtribuidoGeral)}
                  </td>
                </tr>
                <tr className="border-t-2 border-slate-300 bg-slate-100 font-semibold">
                  <td className="sticky left-0 z-10 whitespace-nowrap bg-slate-100 px-4 py-2 text-sm text-slate-900">Total geral</td>
                  {periodos.map((p) => (
                    <td key={p.id} className="whitespace-nowrap px-4 py-2 text-right text-sm text-slate-900">
                      {formatCurrency(totalPeriodo(p.id))}
                    </td>
                  ))}
                  <td className="whitespace-nowrap px-4 py-2 text-right text-sm text-slate-900">
                    {formatCurrency(totalGeral)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        )}

        {!isAdmin && periodos.length > 0 && (
          <p className="mt-3 text-xs text-slate-400">Valores lançados manualmente pelo time de CRM.</p>
        )}
      </section>

      {isAdmin && <div className="mt-6"><FontesOmni /></div>}
    </div>
  )
}
