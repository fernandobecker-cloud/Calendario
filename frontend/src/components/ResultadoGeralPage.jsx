import { Fragment, useState, useCallback, useMemo, useEffect } from 'react'
import {
  ResponsiveContainer, LineChart, Line,
  BarChart, Bar, LabelList,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, Cell,
} from 'recharts'
import DataDelayBanner from './DataDelayBanner'

function formatCurrency(value) {
  if (value == null || isNaN(Number(value))) return '-'
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(value))
}

function getDefaultDates() {
  const today = new Date()
  const firstOfMonth = new Date(today.getFullYear(), today.getMonth(), 1)
  return {
    start: firstOfMonth.toISOString().split('T')[0],
    end: today.toISOString().split('T')[0],
  }
}

function getMonthDateRange(year, month) {
  const y = Number(year)
  const m = Number(month)
  const safeMonth = Math.min(Math.max(m, 1), 12)
  const lastDay = new Date(y, safeMonth, 0).getDate()
  const monthText = String(safeMonth).padStart(2, '0')
  return {
    start: `${y}-${monthText}-01`,
    end: `${y}-${monthText}-${String(lastDay).padStart(2, '0')}`,
  }
}


function shiftDateByYears(dateStr, years) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null
  const [y, m, d] = dateStr.split('-').map(Number)
  const base = new Date(y + years, m - 1, d)
  return base.toISOString().slice(0, 10)
}

function isGa4NoDataError(detail) {
  return String(detail || '').toLowerCase().includes('future currency exchange rate not exist')
}

function formatMetricValue(key, value) {
  if (key === 'purchaseRevenue') {
    return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2 }).format(Number(value || 0))
  }
  return new Intl.NumberFormat('pt-BR').format(Number(value || 0))
}

function formatDateBR(isoDate) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return ''
  const [y, m, d] = isoDate.split('-')
  return `${d}/${m}/${y}`
}

function dateDiffDays(start, end) {
  if (!start || !end) return null
  const s = new Date(start + 'T00:00:00')
  const e = new Date(end + 'T00:00:00')
  const diff = Math.round((e - s) / 86400000) + 1
  return diff > 0 ? diff : null
}

function formatVariation(value) {
  if (value === null || value === undefined) return 'N/A'
  const numeric = Number(value)
  const sign = numeric > 0 ? '+' : ''
  return `${sign}${numeric.toFixed(2)}%`
}

function variationTextColor(value) {
  if (value === null || value === undefined || Number(value) === 0) return 'text-slate-600'
  return Number(value) > 0 ? 'text-emerald-700' : 'text-rose-700'
}

const VIEWS = [
  { key: 'executivo', label: 'Executivo' },
  { key: 'atribuida', label: 'Atribuída Detalhada', curto: 'Atribuída' },
  { key: 'direta', label: 'Direta Detalhada', curto: 'Direta' },
]

const CHANNEL_CONFIG = {
  email:    { label: 'Email',    color: 'text-blue-600',    bg: 'bg-blue-50',    border: 'border-blue-200'    },
  sms:      { label: 'SMS',      color: 'text-orange-600',  bg: 'bg-orange-50',  border: 'border-orange-200'  },
  whatsapp: { label: 'WhatsApp', color: 'text-emerald-600', bg: 'bg-emerald-50', border: 'border-emerald-200' },
}

const CATEGORIA_CONFIG = {
  marketing:    { label: 'Marketing',      bg: 'bg-emerald-50', text: 'text-emerald-700', border: 'border-emerald-200', dot: 'bg-emerald-500' },
  transacional: { label: 'Transacional',   bg: 'bg-amber-50',   text: 'text-amber-700',   border: 'border-amber-200',   dot: 'bg-amber-400'   },
  nps:          { label: 'NPS / Pesquisa', bg: 'bg-blue-50',    text: 'text-blue-700',    border: 'border-blue-200',    dot: 'bg-blue-400'    },
  servico:      { label: 'Serviço / AT',   bg: 'bg-slate-50',   text: 'text-slate-600',   border: 'border-slate-200',   dot: 'bg-slate-400'   },
}

async function fetchJson(url) {
  const res = await fetch(url)
  const json = await res.json().catch(() => null)
  if (!res.ok) return { ok: false, data: null }
  return { ok: true, data: json }
}


function Table({ columns, rows, emptyText = 'Nenhum resultado.' }) {
  if (!rows || rows.length === 0) {
    return <p className="text-sm text-slate-500">{emptyText}</p>
  }
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead>
          <tr className="border-b border-slate-200">
            {columns.map((col) => (
              <th
                key={col.key}
                className={`whitespace-nowrap px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 ${col.right ? 'text-right' : ''}`}
              >
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className={i % 2 === 0 ? 'bg-white' : 'bg-slate-50'}>
              {columns.map((col) => (
                <td
                  key={col.key}
                  className={`whitespace-nowrap px-3 py-2 text-slate-700 ${col.right ? 'text-right tabular-nums' : ''}`}
                >
                  {col.format ? col.format(row[col.key], row) : (row[col.key] ?? '-')}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}


export default function ResultadoGeralPage({ currentRole }) {
  const defaults = getDefaultDates()
  const [activeView, setActiveView] = useState('executivo')
  const [startDate, setStartDate] = useState(defaults.start)
  const [endDate, setEndDate] = useState(defaults.end)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const [executivoData, setExecutivoData] = useState(null)
  const [atribuidaData, setAtribuidaData] = useState(null)
  const [atribuidaByChannel, setAtribuidaByChannel] = useState(null)
  const [atribuidaTopProdutos, setAtribuidaTopProdutos] = useState(null)
  const [atribuidaTopCategorias, setAtribuidaTopCategorias] = useState(null)
  const [diretaRefreshKey, setDiretaRefreshKey] = useState(0)

  const [canalAtribuida, setCanalAtribuida] = useState('')
  const [canalAtribuidaState, setCanalAtribuidaState] = useState({ data: null, loading: false, error: null })
  const [conversao7Dias, setConversao7Dias] = useState({ data: null, loading: false })
  const [dataDelay, setDataDelay] = useState(null)

  useEffect(() => {
    fetch('/api/open-data/emarsys/data-delay')
      .then(r => r.json())
      .then(d => setDataDelay(d))
      .catch(() => {})
  }, [])

  const handleAtualizar = useCallback(async () => {
    if (!startDate) return
    setLoading(true)
    setError('')

    try {
      if (activeView === 'executivo') {
        const [year, month] = startDate.split('-').map(Number)
        const params = new URLSearchParams({ start: startDate, ...(endDate ? { end: endDate } : {}) })
        const dailyParams = new URLSearchParams({ start: startDate, ...(endDate ? { end: endDate } : {}) })
        const canalParams = new URLSearchParams({ start: startDate, end: endDate || startDate })

        // Canal e curva de conversão carregam em paralelo (podem ser lentos — não bloqueiam)
        setCanalAtribuidaState({ data: null, loading: true, error: null })
        fetch(`/api/open-data/emarsys/receita-atribuida-canal?${canalParams}`)
          .then(async res => {
            const json = await res.json().catch(() => null)
            if (!res.ok) {
              setCanalAtribuidaState({ data: null, loading: false, error: json?.detail || `Erro ${res.status}` })
            } else {
              setCanalAtribuidaState({ data: json, loading: false, error: null })
            }
          })
          .catch(err => setCanalAtribuidaState({ data: null, loading: false, error: String(err) }))

        setConversao7Dias({ data: null, loading: true })
        fetch(`/api/open-data/emarsys/conversao-7dias?${canalParams}`)
          .then(async res => {
            const json = await res.json().catch(() => null)
            setConversao7Dias({ data: res.ok ? json : null, loading: false })
          })
          .catch(() => setConversao7Dias({ data: null, loading: false }))

        const [atribuida, ga4, abandoned, daily] = await Promise.all([
          fetchJson(`/api/open-data/emarsys/monthly-revenue?${params}`),
          fetchJson(`/api/ga4/crm/monthly?year=${year}&month=${month}&start=${startDate}&end=${endDate || startDate}`),
          fetchJson(`/api/ga4/acoes-cupom?start=${startDate}&end=${endDate || startDate}`),
          fetchJson(`/api/open-data/emarsys/daily-revenue?${dailyParams}`),
        ])

        const purchaseCrm = Number(ga4.data?.current_year?.purchaseRevenue || 0)
        const purchaseNonCrm = Number(abandoned.data?.receita_somada || 0)

        setExecutivoData({
          atribuida: atribuida.ok ? atribuida.data : null,
          direta: {
            totalConsolidado: purchaseCrm + purchaseNonCrm,
            purchaseCrm,
            purchaseNonCrm,
          },
          dailyRevenue: daily.ok ? (daily.data?.items ?? []) : [],
          comparativoAnoAnterior: daily.ok ? (daily.data?.comparativo_ano_anterior ?? null) : null,
        })
      } else if (activeView === 'atribuida') {
        const params = new URLSearchParams({ start: startDate, ...(endDate ? { end: endDate } : {}), ...(canalAtribuida ? { canal: canalAtribuida } : {}) })
        const [res, monthlyRes, topProdRes, topCatRes] = await Promise.all([
          fetchJson(`/api/open-data/emarsys/audit-receita-por-campanha?${params}`),
          fetchJson(`/api/open-data/emarsys/monthly-revenue?${params}`),
          fetchJson(`/api/open-data/emarsys/atribuida-top-produtos?${params}`),
          fetchJson(`/api/open-data/emarsys/atribuida-top-categorias?${params}`),
        ])
        if (!res.ok) {
          setError('Falha ao carregar dados de receita atribuída.')
          return
        }
        setAtribuidaData({
          items: res.data?.items ?? [],
          totais: res.data?.totais ?? null,
          resumoPorCategoria: res.data?.resumo_por_categoria ?? [],
        })
        setAtribuidaByChannel(monthlyRes.ok ? monthlyRes.data : null)
        setAtribuidaTopProdutos(topProdRes.ok ? topProdRes.data : null)
        setAtribuidaTopCategorias(topCatRes.ok ? topCatRes.data : null)
      } else if (activeView === 'direta') {
        setDiretaRefreshKey((k) => k + 1)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar dados.')
    } finally {
      setLoading(false)
    }
  }, [activeView, startDate, endDate, canalAtribuida])

  return (
    <div className="mx-auto max-w-7xl px-3 py-4 sm:px-4 md:px-6 md:py-8 lg:px-8">
      <h1 className="mb-4 text-xl font-bold text-slate-900 md:mb-6">Resultado Geral</h1>

      {/* No celular o menu lateral vira abas acima do conteúdo */}
      <div className="flex flex-col gap-4 md:flex-row md:gap-6">
        {/* Sidebar */}
        <aside className="md:w-52 md:shrink-0">
          <nav className="flex gap-1 md:flex-col">
            {VIEWS.filter((v) => !v.adminOnly || currentRole === 'admin').map((v) => (
              <button
                key={v.key}
                onClick={() => setActiveView(v.key)}
                className={`flex-1 rounded-lg px-3 py-2.5 text-center text-sm font-semibold transition md:flex-none md:px-4 md:text-left ${
                  activeView === v.key
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <span className="md:hidden">{v.curto || v.label}</span>
                <span className="hidden md:inline">{v.label}</span>
              </button>
            ))}
          </nav>
        </aside>

        {/* Conteúdo */}
        <main className="min-w-0 flex-1">
          {/* Filtro de datas */}
          <section className="mb-6 rounded-2xl border border-slate-200 bg-white p-4 shadow-soft md:p-5">
            <div className="flex flex-wrap items-end gap-4">
              <label className="flex min-w-[130px] flex-1 flex-col gap-1 text-sm text-slate-600 sm:flex-none">
                Data inicial
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                />
              </label>
              <label className="flex min-w-[130px] flex-1 flex-col gap-1 text-sm text-slate-600 sm:flex-none">
                Data final
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                />
              </label>
              {activeView === 'atribuida' && (
                <div className="flex flex-col gap-1">
                  <span className="text-sm text-slate-600">Canal</span>
                  <div className="flex overflow-hidden rounded-lg border border-slate-300">
                    {[
                      { value: '',          label: 'Todos' },
                      { value: 'VAREJO',    label: 'Loja' },
                      { value: 'ECOMMERCE', label: 'E-comm' },
                    ].map((opt) => (
                      <button
                        key={opt.value}
                        onClick={() => setCanalAtribuida(opt.value)}
                        className={`px-4 py-2 text-sm font-semibold transition ${
                          canalAtribuida === opt.value
                            ? 'bg-slate-900 text-white'
                            : 'bg-white text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <button
                onClick={handleAtualizar}
                disabled={loading}
                className="w-full rounded-lg bg-slate-900 px-5 py-2 text-sm font-semibold text-white transition hover:bg-slate-700 disabled:opacity-50 sm:w-auto"
              >
                {loading ? 'Carregando...' : 'Atualizar'}
              </button>
            </div>
          </section>

          {error && (
            <p className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
              {error}
            </p>
          )}

          {activeView === 'executivo' && (
            <ExecutivoView
              data={executivoData}
              loading={loading}
              canalAtribuida={canalAtribuidaState.data}
              canalLoading={canalAtribuidaState.loading}
              canalError={canalAtribuidaState.error}
              startDate={startDate}
              endDate={endDate}
              conversao7Dias={conversao7Dias}
              dataDelay={dataDelay}
            />
          )}
          {activeView === 'atribuida' && (
            <AtribuidaDetalhadaView
              data={atribuidaData}
              loading={loading}
              byChannel={atribuidaByChannel}
              topProdutos={atribuidaTopProdutos}
              topCategorias={atribuidaTopCategorias}
            />
          )}
          {activeView === 'direta' && (
            <DiretaDetalhadaView startDate={startDate} endDate={endDate} refreshKey={diretaRefreshKey} currentRole={currentRole} />
          )}
        </main>
      </div>
    </div>
  )
}

function fmtCurrencyShort(value) {
  const n = Number(value || 0)
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}MM`
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`
  return `R$ ${Math.round(n)}`
}

function ChartTooltip({ active, payload, label }) {
  if (!active || !payload || payload.length === 0) return null
  // Garante ordem: Total iPlace primeiro, Receita Atribuída segundo
  const ordered = ['Total iPlace', 'Receita Atribuída']
    .map((key) => payload.find((p) => p.dataKey === key))
    .filter(Boolean)
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3 text-xs shadow-md">
      <p className="mb-1.5 font-semibold text-slate-700">{label}</p>
      {ordered.map((p) => (
        <p key={p.dataKey} style={{ color: p.color }} className="leading-5">
          {p.name}: {formatCurrency(p.value)}
        </p>
      ))}
    </div>
  )
}

function VariacaoBadge({ pct }) {
  if (pct === null || pct === undefined) {
    return <span className="text-xs font-medium text-slate-400">sem dado no ano anterior</span>
  }
  const positivo = pct >= 0
  return (
    <span className={`text-xs font-semibold ${positivo ? 'text-emerald-600' : 'text-rose-600'}`}>
      {positivo ? '▲' : '▼'} {Math.abs(pct).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% vs ano anterior
    </span>
  )
}

function DailyRevenueChart({ items, comparativoAnoAnterior }) {
  if (!items || items.length === 0) return null

  const data = items.map((r) => ({
    dia: (() => {
      const m = String(r.dia || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
      return m ? `${m[3]}/${m[2]}` : r.dia
    })(),
    'Total iPlace': r.total_iplace,
    'Receita Atribuída': r.receita_atribuida,
  }))

  const totalIplace = items.reduce((s, r) => s + Number(r.total_iplace || 0), 0)
  const totalAtribuida = items.reduce((s, r) => s + Number(r.receita_atribuida || 0), 0)
  const hasDots = data.length <= 31

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-4">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
          Receita dia a dia
        </h2>
        <div className="grid w-full grid-cols-1 gap-3 sm:w-auto sm:grid-cols-2">
          <div className="rounded-xl border border-indigo-100 bg-indigo-50 px-4 py-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-indigo-500">Total iPlace</p>
            <p className="mt-0.5 text-base font-bold text-slate-900">{formatCurrency(totalIplace)}</p>
            {comparativoAnoAnterior && (
              <div className="mt-1 space-y-0.5">
                <p className="text-xs text-slate-500">
                  Ano anterior: {formatCurrency(comparativoAnoAnterior.total_iplace)}
                </p>
                <VariacaoBadge pct={comparativoAnoAnterior.total_iplace_var_pct} />
              </div>
            )}
          </div>
          <div className="rounded-xl border border-emerald-100 bg-emerald-50 px-4 py-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-emerald-600">Receita Atribuída</p>
            <p className="mt-0.5 text-base font-bold text-slate-900">{formatCurrency(totalAtribuida)}</p>
            {comparativoAnoAnterior && (
              <div className="mt-1 space-y-0.5">
                <p className="text-xs text-slate-500">
                  Ano anterior: {formatCurrency(comparativoAnoAnterior.receita_atribuida)}
                </p>
                <VariacaoBadge pct={comparativoAnoAnterior.receita_atribuida_var_pct} />
              </div>
            )}
          </div>
        </div>
      </div>
      {comparativoAnoAnterior && (
        <p className="mb-3 text-xs text-slate-400">
          Comparando com {comparativoAnoAnterior.start_date} a {comparativoAnoAnterior.end_date} (mesmo período, um ano antes)
        </p>
      )}
      <ResponsiveContainer width="100%" height={280}>
        <LineChart data={data} margin={{ top: 4, right: 16, left: 0, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
          <XAxis
            dataKey="dia"
            tick={{ fontSize: 11, fill: '#64748b' }}
            tickLine={false}
            axisLine={false}
          />
          <YAxis
            tickFormatter={fmtCurrencyShort}
            tick={{ fontSize: 11, fill: '#64748b' }}
            tickLine={false}
            axisLine={false}
            width={68}
          />
          <Tooltip content={<ChartTooltip />} />
          <Legend wrapperStyle={{ fontSize: 12, paddingTop: 12 }} />
          <Line
            type="monotone"
            dataKey="Total iPlace"
            stroke="#6366f1"
            strokeWidth={2}
            dot={hasDots}
            activeDot={{ r: 4 }}
          />
          <Line
            type="monotone"
            dataKey="Receita Atribuída"
            stroke="#10b981"
            strokeWidth={2}
            dot={hasDots}
            activeDot={{ r: 4 }}
          />
        </LineChart>
      </ResponsiveContainer>
    </section>
  )
}

const CONVERSAO_COLORS = ['#6366f1','#818cf8','#a5b4fc','#c7d2fe','#e0e7ff','#eef2ff','#f5f3ff']

function ConversaoCurvaChart({ state }) {
  if (state.loading) {
    return (
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">Curva de Conversão — Janela de 7 Dias</h2>
        <p className="text-sm text-slate-400">Carregando…</p>
      </section>
    )
  }
  if (!state.data?.length) return null

  const total = state.data.reduce((s, d) => s + d.pedidos, 0)

  const dataWithPct = state.data.map((d) => ({
    ...d,
    pct: total > 0 ? ((d.pedidos / total) * 100).toFixed(0) + '%' : '—',
  }))

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">Curva de Conversão — Janela de 7 Dias</h2>
      <ResponsiveContainer width="100%" height={240}>
        <BarChart data={dataWithPct} margin={{ top: 24, right: 16, left: 0, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
          <XAxis dataKey="label" tick={{ fontSize: 12 }} axisLine={false} tickLine={false} />
          <YAxis hide />
          <Tooltip
            formatter={(v, name) => [`${((v / total) * 100).toFixed(0)}%`, name]}
            labelFormatter={(l) => l}
            contentStyle={{ fontSize: 12 }}
          />
          <Bar dataKey="pedidos" name="Pedidos" radius={[4, 4, 0, 0]}>
            {dataWithPct.map((_, i) => (
              <Cell key={i} fill={CONVERSAO_COLORS[i % CONVERSAO_COLORS.length]} />
            ))}
            <LabelList dataKey="pct" position="top" style={{ fontSize: 12, fontWeight: 600, fill: '#475569' }} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </section>
  )
}

function CanalAtribuidaCard({ data, startDate, endDate }) {
  const [expandedRegionals, setExpandedRegionals] = useState(new Set())
  const [showRegional, setShowRegional] = useState(false)
  const [exportLoading, setExportLoading] = useState(false)

  const exportSemCanal = async () => {
    if (!startDate) return
    setExportLoading(true)
    try {
      const params = new URLSearchParams({ start: startDate, end: endDate || startDate })
      const res = await fetch(`/api/open-data/emarsys/receita-atribuida-canal/sem-canal?${params}`)
      if (!res.ok) throw new Error(await res.text())
      const rows = await res.json()
      if (!rows.length) { alert('Nenhum pedido Pendente de Atribuição no período.'); return }
      const cols = ['order_id', 'contact_id', 'external_id', 'purchase_date', 'attributed_amount', 'channels', 'campaign_ids']
      const esc = v => { if (v == null) return ''; const s = String(v); return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s }
      const csv = [cols.join(','), ...rows.map(r => cols.map(k => esc(r[k])).join(','))].join('\n')
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
      const a = document.createElement('a'); a.href = url; a.download = `sem-canal-${startDate}.csv`; a.click()
      URL.revokeObjectURL(url)
    } catch (e) { alert(`Erro: ${e.message}`) }
    finally { setExportLoading(false) }
  }

  const toggleRegional = r => setExpandedRegionals(prev => {
    const next = new Set(prev)
    next.has(r) ? next.delete(r) : next.add(r)
    return next
  })

  const totalReceita = (data.canal || []).reduce((s, c) => s + (c.receita || 0), 0)
  const maxCanalReceita = Math.max(...(data.canal || []).map(c => c.receita || 0), 1)

  const canais = (data.canal || []).map(c => ({
    ...c,
    pct: totalReceita > 0 ? (c.receita / totalReceita) * 100 : 0,
  }))

  // Filiais VAREJO com receita real
  const lojas = (data.filial || [])
    .filter(f => f.canal === 'VAREJO')
    .sort((a, b) => (b.receita || 0) - (a.receita || 0))

  // Agrupa lojas por regional usando receita real
  const regionaisMap = {}
  for (const loja of lojas) {
    const reg = loja.regional || 'Outros'
    if (!regionaisMap[reg]) regionaisMap[reg] = { regional: reg, linhas: 0, receita: 0, lojas: [] }
    regionaisMap[reg].linhas += loja.linhas || 0
    regionaisMap[reg].receita += loja.receita || 0
    regionaisMap[reg].lojas.push(loja)
  }
  const regionais = Object.values(regionaisMap).sort((a, b) => (b.receita || 0) - (a.receita || 0))
  const maxRegReceita = regionais[0]?.receita || 1

  const ChevronIcon = ({ open }) => (
    <svg className={`h-3.5 w-3.5 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`}
      viewBox="0 0 20 20" fill="currentColor">
      <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clipRule="evenodd" />
    </svg>
  )

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
          Canal da Receita Atribuída
        </h2>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs text-slate-400">
            {(data.matched_rows || 0).toLocaleString('pt-BR')} pedidos cruzados · {(data.total_pedidos_crm || 0).toLocaleString('pt-BR')} atribuídos
          </span>
          {(data.total_pedidos_crm || 0) > (data.matched_rows || 0) && (
            <button onClick={exportSemCanal} disabled={exportLoading}
              className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50">
              {exportLoading ? '…' : `Exportar Pendente de Atribuição (${(data.total_pedidos_crm - data.matched_rows).toLocaleString('pt-BR')})`}
            </button>
          )}
        </div>
      </div>
      <p className="mb-4 text-xs text-slate-400">
        Receita real por canal — cruzamento direto por número de pedido (vendas_iplace)
      </p>

      {/* Canal summary */}
      <div className="grid gap-3 sm:grid-cols-2 mb-4">
        {canais.map(c => (
          <div key={c.canal} className="rounded-xl border border-slate-100 bg-slate-50 px-4 py-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-700">{c.canal}</span>
              <span className="text-sm font-bold text-slate-900">{formatCurrency(c.receita)}</span>
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
              <div className="h-full rounded-full bg-indigo-500" style={{ width: `${(c.receita / maxCanalReceita) * 100}%` }} />
            </div>
            <p className="mt-1 text-xs text-slate-400">{c.pct.toFixed(1)}% · {c.linhas.toLocaleString('pt-BR')} pedidos</p>
          </div>
        ))}
      </div>

      {/* Abertura por regional / loja */}
      {regionais.length > 0 && (
        <>
          <button
            onClick={() => setShowRegional(v => !v)}
            className="flex items-center gap-2 text-sm font-medium text-indigo-600 hover:text-indigo-800 mb-3"
          >
            <svg className={`h-4 w-4 transition-transform ${showRegional ? 'rotate-180' : ''}`} viewBox="0 0 20 20" fill="currentColor">
              <path fillRule="evenodd" d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06z" clipRule="evenodd" />
            </svg>
            {showRegional ? 'Ocultar' : 'Ver'} abertura por regional ({regionais.length} regionais · {lojas.length} filiais)
          </button>
          {showRegional && (
            <div className="space-y-2">
              {regionais.map(reg => (
                <div key={reg.regional} className="rounded-lg border border-slate-200 bg-white overflow-hidden">
                  <button
                    onClick={() => toggleRegional(reg.regional)}
                    className="w-full flex items-center gap-3 px-4 py-3 hover:bg-slate-50 text-left"
                  >
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-sm font-semibold text-slate-700">{reg.regional}</span>
                        <div className="flex items-center gap-4">
                          <span className="text-xs text-slate-400">{reg.linhas.toLocaleString('pt-BR')} pedidos</span>
                          <span className="text-sm font-bold text-slate-900">{formatCurrency(reg.receita)}</span>
                          <ChevronIcon open={expandedRegionals.has(reg.regional)} />
                        </div>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full bg-indigo-400"
                          style={{ width: `${(reg.receita / maxRegReceita) * 100}%` }}
                        />
                      </div>
                    </div>
                  </button>
                  {expandedRegionals.has(reg.regional) && (
                    <div className="border-t border-slate-100 divide-y divide-slate-50 bg-slate-50">
                      {reg.lojas.map(f => {
                        const maxLojaReceita = reg.lojas[0]?.receita || 1
                        return (
                          <div key={f.codigo_filial} className="flex items-center gap-3 px-6 py-2 text-xs">
                            <span className="w-16 shrink-0 font-semibold text-slate-600">
                              LJ{String(f.codigo_filial).padStart(3, '0')}
                            </span>
                            <span className="flex-1 truncate text-slate-500">{f.nome}</span>
                            <div className="w-24 flex-shrink-0">
                              <div className="h-1 overflow-hidden rounded-full bg-slate-200">
                                <div
                                  className="h-full rounded-full bg-indigo-300"
                                  style={{ width: `${((f.receita || 0) / maxLojaReceita) * 100}%` }}
                                />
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
          )}
        </>
      )}
    </section>
  )
}

function ExecutivoView({ data, loading, canalAtribuida, canalLoading, canalError, startDate, endDate, conversao7Dias, dataDelay }) {
  if (loading) {
    return <p className="text-sm text-slate-500">Carregando...</p>
  }
  if (!data) {
    return (
      <>
        <DataDelayBanner dataDelay={dataDelay} />
        <p className="text-sm text-slate-500">Selecione o período e clique em Atualizar.</p>
      </>
    )
  }

  const { direta, dailyRevenue, comparativoAnoAnterior } = data

  return (
    <div className="flex flex-col gap-4">
      <DataDelayBanner dataDelay={dataDelay} />
      <DailyRevenueChart items={dailyRevenue} comparativoAnoAnterior={comparativoAnoAnterior} />

      {conversao7Dias && <ConversaoCurvaChart state={conversao7Dias} />}

      {/* Canal da Receita Atribuída */}
      {canalLoading ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
          <p className="text-sm text-slate-400">Carregando canal de receita atribuída…</p>
        </section>
      ) : canalError ? (
        <section className="rounded-2xl border border-rose-200 bg-rose-50 p-5">
          <p className="text-sm text-rose-700">{canalError}</p>
        </section>
      ) : canalAtribuida?.canal?.length > 0 ? (
        <CanalAtribuidaCard data={canalAtribuida} startDate={startDate} endDate={endDate} />
      ) : null}

      {/* Receita Direta */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">
          Receita Direta
        </h2>

        <p className="text-4xl font-bold text-slate-900">
          {formatCurrency(direta.totalConsolidado)}
        </p>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <article className="rounded-xl border border-slate-200 p-4">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Receita CRM
            </h3>
            <p className="mt-2 text-xl font-bold text-slate-900">
              {formatCurrency(direta.purchaseCrm)}
            </p>
          </article>
          <article className="rounded-xl border border-slate-200 p-4">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Ações com cupom (fora do CRM)
            </h3>
            <p className="mt-2 text-xl font-bold text-slate-900">
              {formatCurrency(direta.purchaseNonCrm)}
            </p>
          </article>
        </div>
      </section>

    </div>
  )
}

function AtribuidaDetalhadaView({ data, loading, byChannel, topProdutos, topCategorias }) {
  if (loading) {
    return <p className="text-sm text-slate-500">Carregando...</p>
  }
  if (!data) {
    return <p className="text-sm text-slate-500">Selecione o período e clique em Atualizar.</p>
  }

  const { items, totais } = data

  const top5Email = items
    .filter((r) => r.categoria === 'marketing' && r.canal === 'email')
    .slice(0, 5)

  const top5Sms = items
    .filter((r) => r.categoria === 'marketing' && r.canal === 'sms')
    .slice(0, 5)

  const topCols = [
    { key: 'nome_campanha',      label: 'Campanha' },
    { key: 'pedidos_atribuidos', label: 'Pedidos',           right: true },
    { key: 'compradores_unicos', label: 'Compradores',       right: true },
    { key: 'receita_atribuida',  label: 'Receita Atribuída', right: true, format: formatCurrency },
  ]

  const channels = byChannel?.by_channel ?? []
  const prodByReceita = topProdutos ? [...topProdutos].sort((a, b) => b.receita - a.receita) : []
  const prodByPedidos = topProdutos ? [...topProdutos].sort((a, b) => b.pedidos - a.pedidos) : []
  const catByReceita = topCategorias ? [...topCategorias].sort((a, b) => b.receita - a.receita) : []
  const catByPedidos = topCategorias ? [...topCategorias].sort((a, b) => b.pedidos - a.pedidos) : []

  return (
    <div className="flex flex-col gap-4">
      {(byChannel || totais) && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">
            Receita Atribuída
          </h2>

          {totais && (
            <div className="mb-5 grid gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-violet-200 bg-violet-50 p-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-violet-600">Total iPlace</p>
                <p className="mt-1 text-lg font-bold tabular-nums text-slate-900">{formatCurrency(totais.total_crm ?? 0)}</p>
                <p className="mt-0.5 text-xs text-violet-600">todas as compras com CPF</p>
              </div>
              <div className="rounded-xl border border-slate-200 p-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Atribuída CRM</p>
                <p className="mt-1 text-lg font-bold tabular-nums text-slate-900">{formatCurrency(totais.reportado)}</p>
                <p className="mt-0.5 text-xs text-slate-400">
                  {(totais.total_crm ?? 0) > 0
                    ? `${((totais.reportado / totais.total_crm) * 100).toFixed(1)}% do total iPlace`
                    : 'conforme Emarsys'}
                </p>
              </div>
            </div>
          )}

          {channels.length > 0 && (
            <div className={`grid gap-3 sm:grid-cols-3 ${totais ? 'border-t border-slate-100 pt-5' : ''}`}>
              {channels.map((ch) => {
                const cfg = CHANNEL_CONFIG[ch.canal] ?? {
                  label: ch.canal,
                  color: 'text-slate-600',
                  bg: 'bg-slate-50',
                  border: 'border-slate-200',
                }
                return (
                  <article key={ch.canal} className={`rounded-xl border ${cfg.border} ${cfg.bg} p-4`}>
                    <h3 className={`text-xs font-semibold uppercase tracking-wide ${cfg.color}`}>
                      {cfg.label}
                    </h3>
                    <p className="mt-2 text-xl font-bold text-slate-900">
                      {formatCurrency(ch.receita_atribuida)}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {ch.pedidos_atribuidos.toLocaleString('pt-BR')} pedidos
                      {' · '}
                      {ch.compradores_unicos.toLocaleString('pt-BR')} compradores únicos
                    </p>
                  </article>
                )
              })}
            </div>
          )}

        </section>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
        <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-500">
          Top Campanhas Marketing
        </h2>
        <div className="grid gap-6 lg:grid-cols-2">
          <div>
            <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-blue-600">Email</p>
            <Table
              columns={topCols}
              rows={top5Email}
              emptyText="Sem dados de Email no período."
            />
          </div>
          <div>
            <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-orange-600">SMS</p>
            <Table
              columns={topCols}
              rows={top5Sms}
              emptyText="Sem dados de SMS no período."
            />
          </div>
        </div>
      </section>

      {(topProdutos?.length > 0 || topCategorias?.length > 0) && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
          <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-500">
            Top Produtos e Categorias — Todas as Vendas do Período
          </h2>
          <div className="grid gap-6 md:grid-cols-2">
            {prodByReceita.length > 0 && (
              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Top Produtos — Receita</p>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 text-left text-slate-500">
                      <th className="pb-1.5 pr-2 font-medium">#</th>
                      <th className="pb-1.5 pr-2 font-medium">Produto</th>
                      <th className="pb-1.5 text-right font-medium">Receita</th>
                    </tr>
                  </thead>
                  <tbody>
                    {prodByReceita.map((row, i) => (
                      <tr key={i} className="border-b border-slate-50 hover:bg-slate-50">
                        <td className="py-1.5 pr-2 text-slate-400">{i + 1}</td>
                        <td className="py-1.5 pr-2 text-slate-700">{row.produto}</td>
                        <td className="py-1.5 text-right font-semibold text-slate-800">{formatCurrency(row.receita)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {prodByPedidos.length > 0 && (
              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Top Produtos — Quantidade</p>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 text-left text-slate-500">
                      <th className="pb-1.5 pr-2 font-medium">#</th>
                      <th className="pb-1.5 pr-2 font-medium">Produto</th>
                      <th className="pb-1.5 text-right font-medium">Pedidos</th>
                    </tr>
                  </thead>
                  <tbody>
                    {prodByPedidos.map((row, i) => (
                      <tr key={i} className="border-b border-slate-50 hover:bg-slate-50">
                        <td className="py-1.5 pr-2 text-slate-400">{i + 1}</td>
                        <td className="py-1.5 pr-2 text-slate-700">{row.produto}</td>
                        <td className="py-1.5 text-right font-semibold text-slate-800">{row.pedidos.toLocaleString('pt-BR')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {catByReceita.length > 0 && (
              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Top Categorias — Receita</p>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 text-left text-slate-500">
                      <th className="pb-1.5 pr-2 font-medium">#</th>
                      <th className="pb-1.5 pr-2 font-medium">Categoria</th>
                      <th className="pb-1.5 text-right font-medium">Receita</th>
                    </tr>
                  </thead>
                  <tbody>
                    {catByReceita.map((row, i) => (
                      <tr key={i} className="border-b border-slate-50 hover:bg-slate-50">
                        <td className="py-1.5 pr-2 text-slate-400">{i + 1}</td>
                        <td className="py-1.5 pr-2 text-slate-700">{row.categoria}</td>
                        <td className="py-1.5 text-right font-semibold text-slate-800">{formatCurrency(row.receita)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {catByPedidos.length > 0 && (
              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Top Categorias — Quantidade</p>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 text-left text-slate-500">
                      <th className="pb-1.5 pr-2 font-medium">#</th>
                      <th className="pb-1.5 pr-2 font-medium">Categoria</th>
                      <th className="pb-1.5 text-right font-medium">Pedidos</th>
                    </tr>
                  </thead>
                  <tbody>
                    {catByPedidos.map((row, i) => (
                      <tr key={i} className="border-b border-slate-50 hover:bg-slate-50">
                        <td className="py-1.5 pr-2 text-slate-400">{i + 1}</td>
                        <td className="py-1.5 pr-2 text-slate-700">{row.categoria}</td>
                        <td className="py-1.5 text-right font-semibold text-slate-800">{row.pedidos.toLocaleString('pt-BR')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}

    </div>
  )
}

const nfmt = (v) => new Intl.NumberFormat('pt-BR').format(Number(v || 0))

// Tabela "de onde vem" da Receita GA4: compras de sessoes CRM + parte fora do CRM
// de cada acao com cupom marcada para somar.
function OrigemReceitaGa4({ summary, acoes }) {
  const somadas = (acoes?.acoes || []).filter((a) => a.soma)
  const termos = acoes?.termos || []
  const total = summary.totalRevenue || 0
  const pct = (v) => (total ? `${((v / total) * 100).toFixed(1)}%` : '—')
  return (
    <table className="mt-4 w-full max-w-2xl text-sm">
      <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
        <tr>
          <th className="py-1.5">De onde vem</th>
          <th className="py-1.5 text-right">Pedidos</th>
          <th className="py-1.5 text-right">Receita</th>
          <th className="py-1.5 text-right">%</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        <tr>
          <td className="py-1.5">
            Compras de sessões CRM
            {termos.length > 0 && <span className="block text-xs text-slate-400">origem/mídia com: {termos.join(', ')}</span>}
          </td>
          <td className="py-1.5 text-right text-slate-400">—</td>
          <td className="py-1.5 text-right">{formatCurrency(summary.purchaseRevenue)}</td>
          <td className="py-1.5 text-right text-slate-500">{pct(summary.purchaseRevenue)}</td>
        </tr>
        {somadas.map((a) => (
          <tr key={a.nome}>
            <td className="py-1.5">
              {a.nome}
              <span className="block text-xs text-slate-400">cupom, compras fora do CRM</span>
            </td>
            <td className="py-1.5 text-right">{nfmt(a.nao_crm.transactions)}</td>
            <td className="py-1.5 text-right">{formatCurrency(a.nao_crm.purchaseRevenue)}</td>
            <td className="py-1.5 text-right text-slate-500">{pct(a.nao_crm.purchaseRevenue)}</td>
          </tr>
        ))}
        <tr className="font-semibold">
          <td className="py-1.5">Total</td>
          <td />
          <td className="py-1.5 text-right">{formatCurrency(total)}</td>
          <td className="py-1.5 text-right text-slate-500">{total ? '100%' : '—'}</td>
        </tr>
      </tbody>
    </table>
  )
}

const ACAO_VAZIA = { nome: '', tipo: 'exato', cupons: [], soma: true }

// Regras da Receita GA4: termos de origem/midia do CRM e acoes com cupom. Admin edita.
function RegrasGa4({ isAdmin, onSalvo }) {
  const [aberto, setAberto] = useState(false)
  const [regras, setRegras] = useState(null)
  const [rascunho, setRascunho] = useState(null)
  const [novoTermo, setNovoTermo] = useState('')
  const [erro, setErro] = useState('')
  const [salvando, setSalvando] = useState(false)

  const carregar = useCallback(async () => {
    setErro('')
    try {
      const res = await fetch('/api/ga4/regras')
      const json = await res.json().catch(() => null)
      if (!res.ok) throw new Error(json?.detail || `Erro ${res.status}`)
      setRegras(json)
    } catch (e) {
      setErro(e.message)
    }
  }, [])

  useEffect(() => { if (aberto && !regras) carregar() }, [aberto, regras, carregar])

  const editar = () => setRascunho({
    termos: [...regras.termos],
    acoes: regras.acoes.map((a) => ({ ...a, cuponsTexto: a.cupons.join(', ') })),
  })

  const salvar = async () => {
    setErro('')
    setSalvando(true)
    try {
      const corpo = {
        termos: rascunho.termos,
        acoes: rascunho.acoes.map(({ cuponsTexto, ...a }) => ({
          ...a, cupons: (cuponsTexto || '').split(/[\s,;]+/).filter(Boolean),
        })),
      }
      const res = await fetch('/api/ga4/regras', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok) throw new Error(json?.detail || `Erro ${res.status}`)
      setRegras({ ...regras, ...json })
      setRascunho(null)
      onSalvo?.()
    } catch (e) {
      setErro(e.message)
    } finally {
      setSalvando(false)
    }
  }

  const setAcao = (i, campo, valor) => setRascunho((r) => ({
    ...r, acoes: r.acoes.map((a, j) => (j === i ? { ...a, [campo]: valor } : a)),
  }))
  const addTermo = () => {
    const t = novoTermo.trim().toLowerCase()
    if (t && !rascunho.termos.includes(t)) setRascunho((r) => ({ ...r, termos: [...r.termos, t] }))
    setNovoTermo('')
  }

  const ult = regras?.ultima_alteracao
  const input = 'rounded-lg border border-slate-300 px-2 py-1 text-sm'

  return (
    <div className="mt-4">
      <button onClick={() => setAberto(!aberto)} className="text-sm font-medium text-indigo-600 hover:underline">
        {aberto ? '▾' : '▸'} Regras: o que entra na Receita GA4
      </button>
      {aberto && (
        <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
          {erro && <p className="mb-3 text-rose-700">{erro}</p>}
          {!regras ? (
            <p className="text-slate-500">Carregando…</p>
          ) : !rascunho ? (
            <>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Sessão é CRM quando a origem/mídia contém</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {regras.termos.map((t) => (
                  <span key={t} className="rounded-full bg-white px-3 py-0.5 text-slate-700 ring-1 ring-slate-200">{t}</span>
                ))}
              </div>
              <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-slate-500">Ações com cupom</p>
              <ul className="mt-2 space-y-1 text-slate-700">
                {regras.acoes.map((a) => (
                  <li key={a.nome}>
                    <b>{a.nome}</b>: {a.tipo === 'prefixo' ? 'começa com ' : ''}{a.cupons.join(', ')}
                    <span className="text-slate-500"> · {a.soma ? 'soma na Receita GA4 (compras fora do CRM)' : 'só acompanhamento'}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-xs text-slate-500">
                Os termos valem para tudo que separa CRM no GA4 (receita, funil, assistidas, LTV) e também mudam os meses anteriores.
                {ult ? ` Última alteração: ${new Date(ult.atualizado_em).toLocaleString('pt-BR')} por ${ult.atualizado_por}.` : ' Usando as regras padrão.'}
              </p>
              {isAdmin && (
                <button onClick={editar} className="mt-3 rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700">
                  Editar regras
                </button>
              )}
            </>
          ) : (
            <>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Sessão é CRM quando a origem/mídia contém</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {rascunho.termos.map((t) => (
                  <span key={t} className="inline-flex items-center gap-1 rounded-full bg-white px-3 py-0.5 text-slate-700 ring-1 ring-slate-200">
                    {t}
                    <button onClick={() => setRascunho((r) => ({ ...r, termos: r.termos.filter((x) => x !== t) }))}
                      className="text-slate-400 hover:text-rose-600" title="Remover">×</button>
                  </span>
                ))}
                <input value={novoTermo} onChange={(e) => setNovoTermo(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTermo() } }}
                  placeholder="novo termo" className={`${input} w-32`} />
                <button onClick={addTermo} className="text-sm text-indigo-600 hover:underline">+ adicionar</button>
              </div>

              <p className="mt-5 text-xs font-semibold uppercase tracking-wide text-slate-500">Ações com cupom</p>
              <div className="mt-2 space-y-3">
                {rascunho.acoes.map((a, i) => (
                  <div key={i} className="grid gap-2 rounded-lg bg-white p-3 ring-1 ring-slate-200 md:grid-cols-[180px_130px_minmax(0,1fr)_auto_auto] md:items-center">
                    <input value={a.nome} onChange={(e) => setAcao(i, 'nome', e.target.value)} placeholder="Nome da ação" className={input} />
                    <select value={a.tipo} onChange={(e) => setAcao(i, 'tipo', e.target.value)} className={input}>
                      <option value="exato">Cupom exato</option>
                      <option value="prefixo">Começa com</option>
                    </select>
                    <input value={a.cuponsTexto ?? ''} onChange={(e) => setAcao(i, 'cuponsTexto', e.target.value)}
                      placeholder="Cupons separados por vírgula" className={input} />
                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                      <input type="checkbox" checked={a.soma} onChange={(e) => setAcao(i, 'soma', e.target.checked)} />
                      Soma na receita
                    </label>
                    <button onClick={() => setRascunho((r) => ({ ...r, acoes: r.acoes.filter((_, j) => j !== i) }))}
                      className="text-xs text-rose-600 hover:underline">Remover</button>
                  </div>
                ))}
                <button onClick={() => setRascunho((r) => ({ ...r, acoes: [...r.acoes, { ...ACAO_VAZIA, cuponsTexto: '' }] }))}
                  className="text-sm text-indigo-600 hover:underline">+ nova ação</button>
              </div>
              <p className="mt-3 text-xs text-slate-500">
                "Soma na receita" acrescenta só as compras com o cupom que vieram de fora do CRM; as que vieram do CRM já estão nas compras de sessões CRM.
              </p>
              <div className="mt-4 flex gap-3">
                <button onClick={salvar} disabled={salvando}
                  className="rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
                  {salvando ? 'Salvando…' : 'Salvar regras'}
                </button>
                <button onClick={() => { setRascunho(null); setErro('') }} disabled={salvando} className="text-sm text-slate-500 hover:underline">
                  Cancelar
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function AcoesCupomSection({ data, loading, error }) {
  const [aberta, setAberta] = useState(null)
  const th = 'px-3 py-2 text-right'
  const td = 'px-3 py-2 text-right'
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
      <h2 className="text-lg font-semibold text-slate-900">Ações com cupom</h2>
      <p className="text-sm text-slate-600">
        Pedidos com os cupons de cada ação no período, separados entre sessões via CRM e fora do CRM. Clique na ação para ver por cupom.
      </p>
      {error && <p className="mt-4 text-sm text-rose-700">{error}</p>}
      {loading ? (
        <p className="mt-4 text-sm text-slate-600">Carregando ações com cupom...</p>
      ) : !data?.acoes?.length ? (
        <p className="mt-4 text-sm text-slate-600">Sem dados para o período.</p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2">Ação</th>
                <th className={th}>Pedidos</th>
                <th className={th}>Receita</th>
                <th className={th}>Ticket médio</th>
                <th className={th}>Via CRM</th>
                <th className={th}>Fora do CRM</th>
                <th className="px-3 py-2">Na Receita GA4</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.acoes.map((a) => (
                <Fragment key={a.nome}>
                  <tr onClick={() => setAberta(aberta === a.nome ? null : a.nome)} className="cursor-pointer hover:bg-slate-50">
                    <td className="px-3 py-2">
                      <span className="font-medium text-slate-900">{aberta === a.nome ? '▾' : '▸'} {a.nome}</span>
                      <span className="block text-xs text-slate-400">{a.tipo === 'prefixo' ? 'começa com ' : ''}{a.cupons.join(', ')}</span>
                    </td>
                    <td className={td}>{nfmt(a.transactions)}</td>
                    <td className={td}>{formatCurrency(a.purchaseRevenue)}</td>
                    <td className={td}>{formatCurrency(a.average_ticket)}</td>
                    <td className={td}>{formatCurrency(a.crm.purchaseRevenue)}<span className="block text-xs text-slate-400">{nfmt(a.crm.transactions)} ped.</span></td>
                    <td className={td}>{formatCurrency(a.nao_crm.purchaseRevenue)}<span className="block text-xs text-slate-400">{nfmt(a.nao_crm.transactions)} ped.</span></td>
                    <td className="px-3 py-2 text-xs text-slate-600">{a.soma ? 'Soma (fora do CRM)' : 'Só acompanhamento'}</td>
                  </tr>
                  {aberta === a.nome && (a.by_coupon.length ? a.by_coupon.map((c) => (
                    <tr key={`${a.nome}-${c.coupon}`} className="bg-slate-50/60 text-slate-600">
                      <td className="px-3 py-1.5 pl-8">{a.tipo === 'prefixo' ? `${c.coupon}…` : c.coupon}</td>
                      <td className={td}>{nfmt(c.transactions)}</td>
                      <td className={td}>{formatCurrency(c.purchaseRevenue)}</td>
                      <td className={td}>{formatCurrency(c.average_ticket)}</td>
                      <td className={td}>{formatCurrency(c.crm.purchaseRevenue)}</td>
                      <td className={td}>{formatCurrency(c.nao_crm.purchaseRevenue)}</td>
                      <td />
                    </tr>
                  )) : (
                    <tr key={`${a.nome}-vazio`}><td colSpan={7} className="px-3 py-2 pl-8 text-slate-500">Nenhum pedido com esses cupons no período.</td></tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

function DiretaDetalhadaView({ startDate, endDate, refreshKey, currentRole }) {
  const reportYear = startDate ? Number(startDate.split('-')[0]) : new Date().getFullYear()
  const reportMonth = startDate ? Number(startDate.split('-')[1]) : new Date().getMonth() + 1

  const [compStart, setCompStart] = useState('')
  const [compEnd, setCompEnd] = useState('')
  const [compData, setCompData] = useState(null)
  const [compLoading, setCompLoading] = useState(false)
  const [compError, setCompError] = useState('')

  const [ga4Report, setGa4Report] = useState(null)
  const [ga4Loading, setGa4Loading] = useState(false)
  const [ga4Error, setGa4Error] = useState('')

  const [crmAssists, setCrmAssists] = useState(null)
  const [crmAssistsLoading, setCrmAssistsLoading] = useState(false)
  const [crmAssistsError, setCrmAssistsError] = useState('')

  const [crmLtv, setCrmLtv] = useState(null)
  const [crmLtvLoading, setCrmLtvLoading] = useState(false)
  const [crmLtvError, setCrmLtvError] = useState('')

  const [acoesCupom, setAcoesCupom] = useState(null)
  const [acoesCupomLoading, setAcoesCupomLoading] = useState(false)
  const [acoesCupomError, setAcoesCupomError] = useState('')

  const [crmFunnel, setCrmFunnel] = useState(null)
  const [crmFunnelLoading, setCrmFunnelLoading] = useState(false)
  const [crmFunnelError, setCrmFunnelError] = useState('')

  const crmResultsSummary = useMemo(() => {
    const purchaseRevenue = Number(ga4Report?.current_year?.purchaseRevenue || 0)
    const nonCrmRevenue = Number(acoesCupom?.receita_somada || 0)
    return { purchaseRevenue, nonCrmRevenue, totalRevenue: purchaseRevenue + nonCrmRevenue }
  }, [acoesCupom?.receita_somada, ga4Report?.current_year?.purchaseRevenue])

  const loadGa4MonthlyReport = useCallback(async () => {
    setGa4Loading(true)
    setGa4Error('')
    try {
      const periodo = (startDate && endDate) ? `&start=${startDate}&end=${endDate}` : ''
      const response = await fetch(`/api/ga4/crm/monthly?year=${reportYear}&month=${reportMonth}${periodo}`)
      let payload = null
      try { payload = await response.json() } catch (_) { payload = null }
      if (!response.ok) {
        const raw = payload?.detail
        const detail = typeof raw === 'string' ? raw : 'Nao foi possivel carregar resumo de resultados.'
        if (isGa4NoDataError(detail)) { setGa4Report(null); setGa4Error(''); return }
        throw new Error(detail)
      }
      setGa4Report(payload)
    } catch (err) {
      setGa4Report(null)
      setGa4Error(err instanceof Error ? err.message : 'Falha ao carregar resumo de resultados.')
    } finally {
      setGa4Loading(false)
    }
  }, [endDate, reportMonth, reportYear, startDate])

  const loadCrmAssists = useCallback(async () => {
    setCrmAssistsLoading(true)
    setCrmAssistsError('')
    const period = (startDate && endDate) ? { start: startDate, end: endDate } : getMonthDateRange(reportYear, reportMonth)
    try {
      const response = await fetch(`/api/ga4/crm-assists?start=${period.start}&end=${period.end}`)
      let payload = null
      try { payload = await response.json() } catch (_) { payload = null }
      if (!response.ok) {
        const detail = payload?.detail || 'Nao foi possivel carregar assists de CRM.'
        if (isGa4NoDataError(detail)) { setCrmAssists(null); setCrmAssistsError(''); return }
        throw new Error(detail)
      }
      setCrmAssists(payload)
    } catch (err) {
      setCrmAssists(null)
      setCrmAssistsError(err instanceof Error ? err.message : 'Falha ao carregar assists de CRM.')
    } finally {
      setCrmAssistsLoading(false)
    }
  }, [endDate, reportMonth, reportYear, startDate])

  const loadCrmLtv = useCallback(async () => {
    setCrmLtvLoading(true)
    setCrmLtvError('')
    const period = (startDate && endDate) ? { start: startDate, end: endDate } : getMonthDateRange(reportYear, reportMonth)
    try {
      const response = await fetch(`/api/ga4/crm-ltv?start=${period.start}&end=${period.end}`)
      let payload = null
      try { payload = await response.json() } catch (_) { payload = null }
      if (!response.ok) {
        const detail = payload?.detail || 'Nao foi possivel carregar LTV de CRM.'
        if (isGa4NoDataError(detail)) { setCrmLtv(null); setCrmLtvError(''); return }
        throw new Error(detail)
      }
      setCrmLtv(payload)
    } catch (err) {
      setCrmLtv(null)
      setCrmLtvError(err instanceof Error ? err.message : 'Falha ao carregar LTV de CRM.')
    } finally {
      setCrmLtvLoading(false)
    }
  }, [endDate, reportMonth, reportYear, startDate])

  const loadAcoesCupom = useCallback(async () => {
    setAcoesCupomLoading(true)
    setAcoesCupomError('')
    const period = (startDate && endDate) ? { start: startDate, end: endDate } : getMonthDateRange(reportYear, reportMonth)
    try {
      const response = await fetch(`/api/ga4/acoes-cupom?${new URLSearchParams(period).toString()}`)
      let payload = null
      try { payload = await response.json() } catch (_) { payload = null }
      if (!response.ok) {
        const detail = payload?.detail || 'Nao foi possivel carregar as acoes com cupom.'
        if (isGa4NoDataError(detail)) { setAcoesCupom(null); setAcoesCupomError(''); return }
        throw new Error(detail)
      }
      setAcoesCupom(payload)
    } catch (err) {
      setAcoesCupom(null)
      setAcoesCupomError(err instanceof Error ? err.message : 'Falha ao carregar as acoes com cupom.')
    } finally {
      setAcoesCupomLoading(false)
    }
  }, [endDate, reportMonth, reportYear, startDate])

  const loadCrmFunnel = useCallback(async () => {
    setCrmFunnelLoading(true)
    setCrmFunnelError('')
    try {
      const periodo = (startDate && endDate) ? `&start=${startDate}&end=${endDate}` : ''
      const response = await fetch(`/api/ga4/crm-funnel?year=${reportYear}&month=${reportMonth}${periodo}`)
      let payload = null
      try { payload = await response.json() } catch (_) { payload = null }
      if (!response.ok) {
        const detail = payload?.detail || 'Nao foi possivel carregar funil de CRM.'
        if (isGa4NoDataError(detail)) { setCrmFunnel(null); setCrmFunnelError(''); return }
        throw new Error(detail)
      }
      setCrmFunnel(payload)
    } catch (err) {
      setCrmFunnel(null)
      setCrmFunnelError(err instanceof Error ? err.message : 'Falha ao carregar funil de CRM.')
    } finally {
      setCrmFunnelLoading(false)
    }
  }, [endDate, reportMonth, reportYear, startDate])

  const loadComparison = useCallback(async (start, end) => {
    if (!start || !end) return
    setCompLoading(true)
    setCompError('')
    setCompData(null)
    try {
      const [ga4Res, nonCrmRes] = await Promise.all([
        fetch(`/api/ga4/crm/range?start=${start}&end=${end}`),
        fetch(`/api/ga4/acoes-cupom?${new URLSearchParams({ start, end }).toString()}`),
      ])
      let ga4Payload = null
      let nonCrmPayload = null
      try { ga4Payload = await ga4Res.json() } catch (_) { ga4Payload = null }
      try { nonCrmPayload = await nonCrmRes.json() } catch (_) { nonCrmPayload = null }
      const purchaseRevenue = ga4Res.ok ? Number(ga4Payload?.purchaseRevenue || 0) : 0
      const nonCrmRevenue = nonCrmRes.ok ? Number(nonCrmPayload?.receita_somada || 0) : 0
      setCompData({ purchaseRevenue, nonCrmRevenue, totalRevenue: purchaseRevenue + nonCrmRevenue })
    } catch (err) {
      setCompError(err instanceof Error ? err.message : 'Falha ao carregar comparativo.')
    } finally {
      setCompLoading(false)
    }
  }, [])

  // Auto-preenche datas de comparação com YoY quando o período principal muda
  useEffect(() => {
    if (!startDate || !endDate) return
    setCompStart(shiftDateByYears(startDate, -1))
    setCompEnd(shiftDateByYears(endDate, -1))
    setCompData(null)
  }, [startDate, endDate])

  const loadAllResults = useCallback(async () => {
    await Promise.all([
      loadGa4MonthlyReport(),
      loadCrmAssists(),
      loadCrmLtv(),
      loadAcoesCupom(),
      loadCrmFunnel(),
    ])
  }, [
    loadGa4MonthlyReport,
    loadCrmAssists,
    loadCrmLtv,
    loadAcoesCupom,
    loadCrmFunnel,
  ])

  useEffect(() => {
    if (refreshKey > 0) loadAllResults()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]) // eslint-disable-line react-hooks/exhaustive-deps

  if (refreshKey === 0) {
    return <p className="text-sm text-slate-500">Selecione o período e clique em Atualizar.</p>
  }

  const metrics = [
    { key: 'sessions', label: 'Sessoes' },
    { key: 'totalUsers', label: 'Usuarios' },
    { key: 'transactions', label: 'Transacoes' },
    { key: 'purchaseRevenue', label: 'Receita de compras' },
  ]

  return (
    <section className="space-y-5">
      {ga4Error && (
        <section className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-rose-700">{ga4Error}</section>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-soft">
        {/* Header */}
        <div>
          <h2 className="text-xl font-semibold text-slate-900">Receita GA4</h2>
          {startDate && endDate && (
            <p className="mt-0.5 text-sm text-slate-500">
              {formatDateBR(startDate)} → {formatDateBR(endDate)}
              {dateDiffDays(startDate, endDate) && (
                <span className="ml-2 text-slate-400">· {dateDiffDays(startDate, endDate)} dias</span>
              )}
            </p>
          )}
        </div>

        {/* Erros */}
        {acoesCupomError && (
          <p className="mt-3 text-sm text-rose-700">{acoesCupomError}</p>
        )}

        {/* Valor principal */}
        {ga4Loading || acoesCupomLoading ? (
          <p className="mt-5 text-sm text-slate-500">Calculando receita...</p>
        ) : ga4Error ? null : (
          <>
            <p className="mt-5 text-4xl font-bold tracking-tight text-slate-900">
              {formatCurrency(crmResultsSummary.totalRevenue)}
            </p>
            <OrigemReceitaGa4 summary={crmResultsSummary} acoes={acoesCupom} />
          </>
        )}

        <RegrasGa4 isAdmin={currentRole === 'admin'} onSalvo={loadAllResults} />

        <hr className="my-5 border-slate-100" />

        {/* Comparação */}
        <div>
          <p className="mb-2 text-sm font-medium text-slate-600">Comparar com</p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="date" value={compStart}
              onChange={e => { setCompStart(e.target.value); setCompData(null) }}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-slate-300"
            />
            <span className="text-slate-400">→</span>
            <input
              type="date" value={compEnd}
              onChange={e => { setCompEnd(e.target.value); setCompData(null) }}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-slate-300"
            />
            <button
              onClick={() => loadComparison(compStart, compEnd)}
              disabled={!compStart || !compEnd || compLoading}
              className="rounded-lg bg-slate-900 px-4 py-1.5 text-sm font-medium text-white disabled:opacity-40 hover:bg-slate-700 transition-colors"
            >
              {compLoading ? 'Carregando...' : 'Comparar'}
            </button>
          </div>

          {compError && <p className="mt-2 text-sm text-rose-600">{compError}</p>}

          {compData && (() => {
            const base = crmResultsSummary.totalRevenue
            const comp = compData.totalRevenue
            const pct = comp ? ((base - comp) / comp) * 100 : null
            const diff = base - comp
            const isUp = diff >= 0
            const compDays = dateDiffDays(compStart, compEnd)
            return (
              <div className="mt-4 rounded-xl border border-slate-100 bg-slate-50 p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">período comparado</p>
                  <p className="text-xs text-slate-400">
                    {formatDateBR(compStart)} → {formatDateBR(compEnd)}
                    {compDays && <span className="ml-1.5">· {compDays} dias</span>}
                  </p>
                </div>
                <p className="mt-2 text-xl font-semibold text-slate-700">{formatCurrency(comp)}</p>
                <div className="mt-1 text-xs text-slate-400">
                  <span>Compras GA4: {formatCurrency(compData.purchaseRevenue)}</span>
                  <span className="ml-4">Ações com cupom (fora do CRM): {formatCurrency(compData.nonCrmRevenue)}</span>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <span className={`text-lg font-bold ${isUp ? 'text-emerald-600' : 'text-rose-600'}`}>
                    {isUp ? '▲' : '▼'} {pct != null ? `${Math.abs(pct).toFixed(2)}%` : '—'}
                  </span>
                  <span className={`text-sm font-medium ${isUp ? 'text-emerald-600' : 'text-rose-600'}`}>
                    {isUp ? '+' : ''}{formatCurrency(diff)}
                  </span>
                </div>
              </div>
            )
          })()}
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
        {ga4Loading ? (
          <p className="text-sm text-slate-600">Carregando resultados do GA4...</p>
        ) : !ga4Report ? (
          <p className="text-sm text-slate-600">Selecione periodo e clique em atualizar.</p>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {metrics.map((metric) => (
              <article key={metric.key} className="rounded-xl border border-slate-200 p-4">
                <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">{metric.label}</h2>
                <p className="mt-2 text-2xl font-semibold text-slate-900">
                  {formatMetricValue(metric.key, ga4Report.current_year?.[metric.key])}
                </p>
                <p className="mt-1 text-sm text-slate-600">
                  Ano anterior: {formatMetricValue(metric.key, ga4Report.last_year?.[metric.key])}
                </p>
                <p className={`mt-1 text-sm font-semibold ${variationTextColor(ga4Report.variation?.[metric.key])}`}>
                  Variacao: {formatVariation(ga4Report.variation?.[metric.key])}
                </p>
              </article>
            ))}
          </div>
        )}
      </section>

      <AcoesCupomSection data={acoesCupom} loading={acoesCupomLoading} error={acoesCupomError} />

      <section className="grid gap-4 md:grid-cols-2">
        <article className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft">
          <h2 className="text-lg font-semibold text-slate-900">Assistencia de Conversao (CRM)</h2>
          <p className="mt-1 text-sm text-slate-600">Periodo selecionado por sessoes e usuarios CRM assistidos.</p>
          {crmAssistsError && <p className="mt-4 text-sm text-rose-700">{crmAssistsError}</p>}
          {crmAssistsLoading ? (
            <p className="mt-4 text-sm text-slate-600">Carregando assists...</p>
          ) : crmAssists ? (
            <div className="mt-4 grid gap-3 text-sm">
              <p>
                <span className="font-semibold text-slate-900">Sessoes CRM:</span>{' '}
                {new Intl.NumberFormat('pt-BR').format(Number(crmAssists.crm_sessions || 0))}
              </p>
              <p>
                <span className="font-semibold text-slate-900">Usuarios CRM:</span>{' '}
                {new Intl.NumberFormat('pt-BR').format(Number(crmAssists.crm_users || 0))}
              </p>
              <p>
                <span className="font-semibold text-slate-900">Compras assistidas:</span>{' '}
                {new Intl.NumberFormat('pt-BR').format(Number(crmAssists.assisted_purchases || 0))}
              </p>
              <p>
                <span className="font-semibold text-slate-900">Receita assistida:</span>{' '}
                {formatCurrency(crmAssists.assisted_revenue)}
              </p>
            </div>
          ) : (
            <p className="mt-4 text-sm text-slate-600">Sem dados para o periodo.</p>
          )}
        </article>

        <article className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft">
          <h2 className="text-lg font-semibold text-slate-900">LTV do CRM</h2>
          <p className="mt-1 text-sm text-slate-600">Coorte de usuarios adquiridos por CRM no periodo selecionado.</p>
          {crmLtvError && <p className="mt-4 text-sm text-rose-700">{crmLtvError}</p>}
          {crmLtvLoading ? (
            <p className="mt-4 text-sm text-slate-600">Carregando LTV...</p>
          ) : crmLtv ? (
            <div className="mt-4 grid gap-3 text-sm">
              <p>
                <span className="font-semibold text-slate-900">Novos usuarios CRM:</span>{' '}
                {new Intl.NumberFormat('pt-BR').format(Number(crmLtv.crm_new_users || 0))}
              </p>
              <p>
                <span className="font-semibold text-slate-900">Receita total da coorte:</span>{' '}
                {formatCurrency(crmLtv.total_revenue_from_crm_users)}
              </p>
              <p>
                <span className="font-semibold text-slate-900">LTV medio CRM:</span>{' '}
                {formatCurrency(crmLtv.crm_ltv)}
              </p>
            </div>
          ) : (
            <p className="mt-4 text-sm text-slate-600">Sem dados para o periodo.</p>
          )}
        </article>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
        <h2 className="text-lg font-semibold text-slate-900">Funil de Conversao CRM</h2>
        <p className="mt-1 text-sm text-slate-600">Progressao do CRM: entrada, produto, carrinho, checkout e compra.</p>
        {crmFunnelError && <p className="mt-4 text-sm text-rose-700">{crmFunnelError}</p>}
        {crmFunnelLoading ? (
          <p className="mt-4 text-sm text-slate-600">Carregando funil...</p>
        ) : crmFunnel ? (
          <div className="mt-4 grid gap-4 md:grid-cols-5">
            {[
              { label: 'Sessoes', value: crmFunnel.sessions, rate: null },
              { label: 'Produto', value: crmFunnel.product_view, rate: crmFunnel.conversion_rates?.view_rate },
              { label: 'Carrinho', value: crmFunnel.add_to_cart, rate: crmFunnel.conversion_rates?.cart_rate },
              { label: 'Checkout', value: crmFunnel.checkout, rate: crmFunnel.conversion_rates?.checkout_rate },
              { label: 'Compra', value: crmFunnel.purchase, rate: crmFunnel.conversion_rates?.purchase_rate },
            ].map((step) => (
              <article key={step.label} className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{step.label}</h3>
                <p className="mt-2 text-2xl font-semibold text-slate-900">
                  {new Intl.NumberFormat('pt-BR').format(Number(step.value || 0))}
                </p>
                {step.rate !== null && step.rate !== undefined && (
                  <p className="mt-1 text-sm text-slate-600">Taxa: {(Number(step.rate) * 100).toFixed(2)}%</p>
                )}
              </article>
            ))}
          </div>
        ) : (
          <p className="mt-4 text-sm text-slate-600">Sem dados para o periodo.</p>
        )}
      </section>
    </section>
  )
}

