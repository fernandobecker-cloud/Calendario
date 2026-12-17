import { useCallback, useEffect, useMemo, useState } from 'react'
import { extrairDetalheErro } from './sacUtils'

const num = (v) => Number(v || 0).toLocaleString('pt-BR')
const pct = (v, t) => (t ? `${((100 * v) / t).toFixed(1)}%` : '—')
const dataHora = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—')

function horasTexto(h) {
  if (h == null) return 'sem eventos no período'
  if (h < 1) return `há ${Math.max(1, Math.round(h * 60))} min`
  if (h < 48) return `há ${h.toFixed(1).replace('.', ',')} h`
  return `há ${Math.round(h / 24)} dias`
}

// Silêncio fora do normal: já passou do maior intervalo sem eventos que esse evento teve no período
// (assim um evento que chega uma vez por dia não fica vermelho de madrugada).
function silencioAnormal(tipo, inicio, fim) {
  const h = tipo.horas_sem_evento
  if (h == null || h < 2) return false
  const valores = horasDoPeriodo(inicio, fim).map((x) => tipo.por_hora[x] || 0)
  const atual = Math.floor(h)
  let maior = 0
  let corrida = 0
  for (const v of valores.slice(0, Math.max(0, valores.length - atual))) {
    corrida = v ? 0 : corrida + 1
    if (v === 0 && corrida > maior) maior = corrida
  }
  const comEventos = valores.filter(Boolean).length
  return comEventos >= 3 && h > maior + 1
}

const p2 = (n) => String(n).padStart(2, '0')
const chaveHora = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:00`

// Horas de `inicio` 00:00 até `fim` 23:00 (ou até agora), no formato da API (fuso do navegador = Brasília).
function horasDoPeriodo(inicio, fim) {
  const lista = []
  const d = new Date(`${inicio}T00:00:00`)
  const ultimo = new Date(Math.min(new Date(`${fim}T23:00:00`).getTime(), Date.now()))
  while (d <= ultimo) {
    lista.push(chaveHora(d))
    d.setHours(d.getHours() + 1)
  }
  return lista
}

const diasNoPeriodo = (inicio, fim) => Math.round((new Date(`${fim}T12:00:00`) - new Date(`${inicio}T12:00:00`)) / 86400000) + 1
const diaBR = (iso) => (iso || '').split('-').reverse().join('/')

function hojeISO(deslocamento = 0) {
  const d = new Date()
  d.setDate(d.getDate() + deslocamento)
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
}

function GraficoHoras({ tipo, inicio, fim }) {
  const horas = useMemo(() => horasDoPeriodo(inicio, fim), [inicio, fim])
  const valores = horas.map((h) => tipo.por_hora[h] || 0)
  const max = Math.max(1, ...valores)
  const vazias = valores.filter((v) => v === 0).length
  return (
    <div>
      <div className="flex h-28 items-end gap-px rounded-lg bg-slate-50 p-2">
        {horas.map((h, i) => (
          <div key={h} title={`${h.replace('T', ' ')} · ${num(valores[i])} evento(s)`}
            className={`flex-1 rounded-sm ${valores[i] ? 'bg-indigo-500' : 'bg-rose-200'}`}
            style={{ height: `${valores[i] ? Math.max(4, (valores[i] / max) * 100) : 3}%` }} />
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-slate-400">
        <span>{horas[0].slice(8, 10)}/{horas[0].slice(5, 7)}</span>
        <span>{vazias} hora(s) sem nenhum evento (em vermelho)</span>
        <span>{horas.length ? `${horas[horas.length - 1].slice(8, 10)}/${horas[horas.length - 1].slice(5, 7)}` : ''}</span>
      </div>
    </div>
  )
}

function ListaContatos({ titulo, itens, total, mostrarTempos, rotulos = ['Faturado em', 'Microstatus recebidos'] }) {
  const [aberta, setAberta] = useState(false)
  if (!total) return null
  const copiar = () => navigator.clipboard?.writeText(itens.map((i) => i.contact_id).join('\n'))
  return (
    <details className="rounded-xl border border-slate-200" open={aberta} onToggle={(e) => setAberta(e.currentTarget.open)}>
      <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-slate-700">
        {titulo} <span className="font-normal text-slate-500">({num(total)}{total > itens.length ? `, mostrando ${itens.length}` : ''})</span>
      </summary>
      <div className="border-t border-slate-100 p-4">
        <button type="button" onClick={copiar} className="mb-3 text-xs font-semibold text-indigo-600 hover:underline">
          Copiar os contact_id
        </button>
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-white text-left text-slate-500">
              <tr><th className="py-1 pr-3">contact_id</th><th className="py-1 pr-3">{rotulos[0]}</th>{mostrarTempos && <th className="py-1">{rotulos[1]}</th>}</tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {itens.map((i) => (
                <tr key={`${i.contact_id}-${i.faturado_em}`}>
                  <td className="py-1 pr-3 font-mono">{i.contact_id}</td>
                  <td className="py-1 pr-3 whitespace-nowrap">{dataHora(i.faturado_em)}{i.faturados > 1 ? ` (${i.faturados} faturados)` : ''}</td>
                  {mostrarTempos && <td className="py-1">{i.tempos.map(dataHora).join(' · ')}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </details>
  )
}

function duracao(min) {
  if (min == null) return '—'
  if (min < 60) return `${min} min`
  if (min < 48 * 60) return `${(min / 60).toFixed(1).replace('.', ',')} h`
  return `${(min / 1440).toFixed(1).replace('.', ',')} dias`
}

function AtrasoEnvio({ atraso, inicio, fim, nomeMicro }) {
  if (!atraso) return null
  if (atraso.erro) {
    return (
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
        <h3 className="text-base font-semibold text-slate-900">Do {nomeMicro} ao e-mail</h3>
        <p className="mt-2 text-sm text-rose-700">{atraso.erro}</p>
      </section>
    )
  }
  const total = atraso.eventos
  const cores = {
    'ate 15 min': 'bg-emerald-600', '15 min a 2 h': 'bg-emerald-400', '2 a 24 h': 'bg-amber-400',
    '1 a 3 dias': 'bg-orange-500', 'mais de 3 dias': 'bg-rose-600', 'sem e-mail': 'bg-slate-400',
  }
  const rotulo = { 'ate 15 min': 'Até 15 min' }
  const lista = (titulo, itens, qtd) => (
    <ListaContatos titulo={titulo} total={qtd}
      itens={itens.map((i) => ({ contact_id: i.contact_id, faturado_em: i.chegou_em, faturados: 1,
        tempos: i.enviado_em ? [i.enviado_em] : [] }))}
      mostrarTempos rotulos={['Evento chegou', 'E-mail enviado']} />
  )
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
      <h3 className="text-base font-semibold text-slate-900">Do {nomeMicro} ao e-mail</h3>
      <p className="mt-1 text-sm text-slate-600">
        Cada {nomeMicro} que chegou de {diaBR(inicio)} a {diaBR(fim)} (menos as últimas 24 h, para dar tempo de o envio aparecer) e quanto
        tempo levou até sair o e-mail de campanha com “{atraso.campanha}” no nome para o mesmo contato.
      </p>
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Eventos analisados</p><p className="text-xl font-semibold">{num(total)}</p></div>
        <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Tempo até o e-mail (mediana)</p><p className="text-xl font-semibold">{duracao(atraso.mediana_min)}</p></div>
        <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">90% saíram em até</p><p className="text-xl font-semibold">{duracao(atraso.p90_min)}</p></div>
      </div>
      <div className="mt-5 space-y-2">
        {Object.entries(atraso.faixas).map(([k, v]) => (
          <div key={k} className="flex items-center gap-3 text-sm">
            <span className="w-40 shrink-0 text-slate-600">{rotulo[k] || k.charAt(0).toUpperCase() + k.slice(1)}</span>
            <div className="h-3 flex-1 overflow-hidden rounded-full bg-slate-100">
              <div className={`h-full ${cores[k]}`} style={{ width: total ? `${(100 * v) / total}%` : 0 }} />
            </div>
            <span className="w-32 shrink-0 text-right text-slate-700">{num(v)} · {pct(v, total)}</span>
          </div>
        ))}
      </div>
      <div className="mt-4 space-y-3">
        {lista('E-mails que saíram mais de 1 dia depois do evento', atraso.atrasados,
          (atraso.faixas['1 a 3 dias'] || 0) + (atraso.faixas['mais de 3 dias'] || 0))}
        {lista(`${nomeMicro} sem e-mail em até 7 dias`, atraso.sem_email, atraso.faixas['sem e-mail'] || 0)}
      </div>
    </section>
  )
}

function diasDoPeriodo(inicio, fim) {
  const dias = []
  for (let d = new Date(`${inicio}T12:00:00`); d <= new Date(`${fim}T12:00:00`); d.setDate(d.getDate() + 1)) {
    dias.push(`${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`)
  }
  return dias
}

const dataHoraAno = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—')

// Consulta de um evento pelo número: em que dias chegou e as últimas ocorrências.
function ConsultaEvento() {
  const [busca, setBusca] = useState('')
  const [inicio, setInicio] = useState(hojeISO(-29))
  const [fim, setFim] = useState(hojeISO())
  const [nomes, setNomes] = useState([])
  const [r, setR] = useState(null)
  const [erro, setErro] = useState('')
  const [carregando, setCarregando] = useState(false)

  useEffect(() => {
    fetch('/api/eventos-externos/nomes').then((res) => (res.ok ? res.json() : null))
      .then((j) => j && setNomes(j.items || [])).catch(() => {})
  }, [])

  // Aceita o número ou o nome escolhido na lista ("2652 · Microstatus").
  const idDigitado = () => {
    const m = busca.trim().match(/^(\d+)/)
    if (m) return m[1]
    const achado = nomes.find((n) => n.nome.toLowerCase() === busca.trim().toLowerCase())
    return achado ? String(achado.id) : ''
  }

  const consultar = async () => {
    const id = idDigitado()
    if (!id) { setErro('Informe o número do evento (ou escolha um nome da lista).'); return }
    setErro('')
    setCarregando(true)
    try {
      const res = await fetch(`/api/eventos-externos/evento?${new URLSearchParams({ id, inicio, fim })}`)
      const json = await res.json().catch(() => null)
      if (!res.ok) throw new Error(extrairDetalheErro(json) || `Erro ${res.status}`)
      setR(json)
    } catch (e) {
      setErro(e.message)
      setR(null)
    } finally {
      setCarregando(false)
    }
  }

  const dias = r ? diasDoPeriodo(r.inicio, r.fim) : []
  const porDia = Object.fromEntries((r?.por_dia || []).map((d) => [d.dia, d]))
  const max = Math.max(1, ...(r?.por_dia || []).map((d) => d.eventos))
  const copiar = () => navigator.clipboard?.writeText((r?.ultimas_ocorrencias || []).map((o) => o.contact_id).join('\n'))

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
      <h3 className="text-base font-semibold text-slate-900">Consultar um evento pelo número</h3>
      <p className="mt-1 text-sm text-slate-600">
        Mostra em que dias e horários o evento chegou na Emarsys e as últimas 100 ocorrências (para quem e quando).
        Bom para testar eventos novos. O Open Data costuma ter algumas horas de atraso.
      </p>
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm text-slate-600">
          Número (ID) ou nome do evento
          <input type="text" list="nomes-eventos" value={busca} onChange={(e) => setBusca(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && consultar()} placeholder="Ex.: 2652"
            className="w-72 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900" />
          <datalist id="nomes-eventos">
            {nomes.map((n) => <option key={n.id} value={`${n.id} · ${n.nome}`} />)}
          </datalist>
        </label>
        <label className="flex flex-col gap-1 text-sm text-slate-600">
          Data inicial
          <input type="date" value={inicio} max={fim} onChange={(e) => setInicio(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900" />
        </label>
        <label className="flex flex-col gap-1 text-sm text-slate-600">
          Data final
          <input type="date" value={fim} min={inicio} max={hojeISO()} onChange={(e) => setFim(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900" />
        </label>
        <button type="button" onClick={consultar} disabled={carregando}
          className="rounded-lg bg-slate-900 px-5 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50">
          {carregando ? 'Consultando…' : 'Consultar'}
        </button>
      </div>
      <p className="mt-2 text-xs text-slate-500">Até 366 dias por consulta.</p>
      {erro && <p className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-700">{erro}</p>}

      {r && (
        <div className="mt-5">
          <p className="text-sm font-semibold text-slate-800">
            Evento {r.id}{r.nome ? ` · ${r.nome}` : ''} <span className="font-normal text-slate-500">· {diaBR(r.inicio)} a {diaBR(r.fim)}</span>
          </p>
          {!r.total ? (
            <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              Nenhuma ocorrência desse evento no período. Confira o número e lembre que o Open Data pode levar algumas horas para mostrar eventos recentes.
            </p>
          ) : (
            <>
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Ocorrências</p><p className="text-xl font-semibold">{num(r.total)}</p></div>
                <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Dias com evento</p><p className="text-xl font-semibold">{num(r.dias_com_evento)} <span className="text-sm font-normal text-slate-500">de {dias.length}</span></p></div>
                <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Primeira no período</p><p className="text-sm font-semibold">{dataHoraAno(r.primeiro)}</p></div>
                <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Última</p><p className="text-sm font-semibold">{dataHoraAno(r.ultimo)}</p></div>
              </div>
              <div className="mt-4">
                <div className="flex h-28 items-end gap-px rounded-lg bg-slate-50 p-2">
                  {dias.map((d) => {
                    const v = porDia[d]?.eventos || 0
                    return (
                      <div key={d} title={`${diaBR(d)} · ${num(v)} evento(s)${v ? ` · ${num(porDia[d].contatos)} contato(s)` : ''}`}
                        className={`flex-1 rounded-sm ${v ? 'bg-indigo-500' : 'bg-slate-200'}`}
                        style={{ height: `${v ? Math.max(4, (v / max) * 100) : 3}%` }} />
                    )
                  })}
                </div>
                <div className="mt-1 flex justify-between text-[11px] text-slate-400">
                  <span>{diaBR(r.inicio)}</span><span>passe o mouse numa barra para ver o dia</span><span>{diaBR(r.fim)}</span>
                </div>
              </div>
              <details className="mt-4 rounded-xl border border-slate-200">
                <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-slate-700">Dias com evento ({num(r.dias_com_evento)})</summary>
                <div className="max-h-80 overflow-auto border-t border-slate-100 p-4">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-white text-left text-slate-500">
                      <tr><th className="py-1 pr-3">Dia</th><th className="py-1 pr-3 text-right">Eventos</th><th className="py-1 pr-3 text-right">Contatos</th><th className="py-1 pr-3">Primeiro</th><th className="py-1">Último</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-slate-700">
                      {[...r.por_dia].reverse().map((d) => (
                        <tr key={d.dia}>
                          <td className="py-1 pr-3">{diaBR(d.dia)}</td>
                          <td className="py-1 pr-3 text-right">{num(d.eventos)}</td>
                          <td className="py-1 pr-3 text-right">{num(d.contatos)}</td>
                          <td className="py-1 pr-3">{dataHora(d.primeiro)}</td>
                          <td className="py-1">{dataHora(d.ultimo)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
              <details className="mt-3 rounded-xl border border-slate-200">
                <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-slate-700">
                  Últimas ocorrências <span className="font-normal text-slate-500">({num(r.ultimas_ocorrencias.length)}{r.total > r.ultimas_ocorrencias.length ? ` de ${num(r.total)}` : ''})</span>
                </summary>
                <div className="border-t border-slate-100 p-4">
                  <button type="button" onClick={copiar} className="mb-3 text-xs font-semibold text-indigo-600 hover:underline">Copiar os contact_id</button>
                  <div className="max-h-96 overflow-auto">
                    <table className="w-full text-xs">
                      <thead className="sticky top-0 bg-white text-left text-slate-500">
                        <tr><th className="py-1 pr-3">contact_id</th><th className="py-1 pr-3">customer_id</th><th className="py-1 pr-3">Chegou em</th><th className="py-1">No Open Data em</th></tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-slate-700">
                        {r.ultimas_ocorrencias.map((o, i) => (
                          <tr key={`${o.contact_id}-${o.chegou_em}-${i}`}>
                            <td className="py-1 pr-3 font-mono">{o.contact_id || '—'}</td>
                            <td className="py-1 pr-3 font-mono">{o.customer_id || '—'}</td>
                            <td className="py-1 pr-3 whitespace-nowrap">{dataHoraAno(o.chegou_em)}</td>
                            <td className="py-1 whitespace-nowrap">{dataHoraAno(o.carregado_em)}{o.horas_ate_open_data != null ? ` (+${String(o.horas_ate_open_data).replace('.', ',')} h)` : ''}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </details>
            </>
          )}
        </div>
      )}
    </section>
  )
}

const TIPO_USO = { programs: 'Programa', program: 'Programa', emails: 'E-mail', email: 'E-mail' }

// Grupos por lógica de negócio, pelo nome do evento (sem acento, minúsculo). O primeiro que bater decide,
// por isso os mais específicos vêm antes (ex.: "Cancelamento_buyback" é Buyback, não Pedido).
const GRUPOS_EVENTO = [
  // "at_" no começo = assistência técnica (ex.: at_pronto_retirada, at_lembrete). Antes de Pedido por causa do "retirada".
  ['Assistência técnica', /^at[_\-\s]|assistencia|tecnic|reparo|conserto/],
  ['Buyback / troca', /buyback|trade|troca/],
  ['iPlace Club', /club|clube|cobranca|assinatura|finaliza|renova|sustenta|mensalidade/],
  ['Pagamentos (Hoje Pay)', /pay|credito|limite/],
  ['Transacional de pedido', /pedido|recebido|aprovad|faturad|microstatus|entreg|envi|despach|transport|separa|retirad|cancel|pagament|boleto|pix|nota|estorno|devolu/],
  ['Cadastro e acesso', /token|senha|cadastr|login|verifica|confirm/],
  ['Navegação e interesse', /orc|carrinho|wishlist|favorit|visualiz|interesse|lead/],
]
const OUTROS = 'Outros'
const semAcento = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const grupoDoEvento = (nome) => (GRUPOS_EVENTO.find(([, re]) => re.test(semAcento(nome))) || [OUTROS])[0]

function agrupar(tipos) {
  const grupos = new Map()
  for (const t of tipos) {
    const g = grupoDoEvento(t.nome)
    if (!grupos.has(g)) grupos.set(g, { nome: g, eventos: 0, itens: [] })
    const grupo = grupos.get(g)
    grupo.eventos += t.eventos
    grupo.itens.push(t)
  }
  // Maior volume primeiro; "Outros" sempre por último.
  return [...grupos.values()].sort((a, b) => (a.nome === OUTROS) - (b.nome === OUTROS) || b.eventos - a.eventos)
}

function Usos({ usos }) {
  if (usos === undefined || usos === null) {
    return <span className="text-xs text-slate-400" title="A API da Emarsys não respondeu (permissão externalevent.usages?)">?</span>
  }
  if (!usos.length) {
    return <span className="text-xs font-medium text-amber-700" title="Chega na Emarsys, mas nenhum programa ou e-mail usa">Nenhum uso</span>
  }
  const texto = (u) => `${TIPO_USO[String(u.tipo).toLowerCase()] ? `${TIPO_USO[String(u.tipo).toLowerCase()]}: ` : ''}${u.nome}${u.status ? ` (${u.status})` : ''}`
  return (
    <div className="max-w-xs text-xs text-slate-600" title={usos.map(texto).join('\n')}>
      {usos.slice(0, 3).map((u, i) => <p key={i} className="truncate">{texto(u)}</p>)}
      {usos.length > 3 && <p className="text-slate-400">+{usos.length - 3} (passe o mouse)</p>}
    </div>
  )
}

export default function MonitorEventosPage() {
  const [inicio, setInicio] = useState(hojeISO(-12))
  const [fim, setFim] = useState(hojeISO(-5))
  const [prazo, setPrazo] = useState(15)
  const [dados, setDados] = useState(null)
  const [erro, setErro] = useState('')
  const [carregando, setCarregando] = useState(false)
  const [tipoSel, setTipoSel] = useState(null)

  const carregar = useCallback(async () => {
    setErro('')
    setCarregando(true)
    try {
      const res = await fetch(`/api/eventos-externos/monitor?${new URLSearchParams({ inicio, fim, prazo })}`)
      const json = await res.json().catch(() => null)
      if (!res.ok) throw new Error(extrairDetalheErro(json) || `Erro ${res.status}`)
      setDados(json)
      setTipoSel((s) => s ?? json.microstatus_id)
    } catch (e) {
      setErro(e.message)
    } finally {
      setCarregando(false)
    }
  }, [inicio, fim, prazo])

  useEffect(() => { carregar() }, []) // eslint-disable-line react-hooks/exhaustive-deps -- depois, só no botão

  const seq = dados?.sequencia
  const tipo = dados?.tipos.find((t) => t.id === Number(tipoSel))
  const nomeMicro = dados?.tipos.find((t) => t.id === dados.microstatus_id)?.nome || 'Microstatus'
  const total = seq?.clientes_faturados || 0
  const barras = seq ? [
    { k: '0', rotulo: 'Nenhum Microstatus', cor: 'bg-rose-500' },
    { k: '1', rotulo: 'Só 1', cor: 'bg-amber-500' },
    { k: '2', rotulo: '2', cor: 'bg-sky-500' },
    { k: '3', rotulo: '3', cor: 'bg-emerald-500' },
    { k: '4+', rotulo: '4 ou mais', cor: 'bg-emerald-700' },
  ] : []

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
        <h2 className="text-lg font-semibold text-slate-900">Monitor de eventos externos</h2>
        <p className="mt-1 text-sm text-slate-600">
          O que chegou na Emarsys pelos eventos externos (tabela do Open Data). A Emarsys só registra <i>que</i> o evento
          chegou, para quem e quando, não o conteúdo; por isso a checagem do Microstatus olha a sequência do pedido:
          quem recebeu <b>Faturado</b> deveria receber depois os <b>Microstatus</b> da transportadora.
        </p>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-sm text-slate-600">
            Data inicial
            <input type="date" value={inicio} max={fim} onChange={(e) => setInicio(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900" />
          </label>
          <label className="flex flex-col gap-1 text-sm text-slate-600">
            Data final
            <input type="date" value={fim} min={inicio} max={hojeISO()} onChange={(e) => setFim(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900" />
          </label>
          <label className="flex flex-col gap-1 text-sm text-slate-600">
            Contar Microstatus até
            <select value={prazo} onChange={(e) => setPrazo(Number(e.target.value))} className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900">
              {[5, 7, 10, 15, 20, 30].map((d) => <option key={d} value={d}>{d} dias depois do Faturado</option>)}
            </select>
          </label>
          <button type="button" onClick={carregar} disabled={carregando}
            className="rounded-lg bg-slate-900 px-5 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50">
            {carregando ? 'Consultando…' : 'Atualizar'}
          </button>
        </div>
        <p className="mt-3 text-xs text-slate-500">
          As datas valem para tudo: Faturados do período (com os Microstatus que chegaram depois, mesmo após a data final),
          os Microstatus que viraram e-mail e o volume de eventos. Até 92 dias por consulta.
        </p>
        {erro && <p className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-700">{erro}</p>}
      </section>

      {carregando && !dados && <p className="text-sm text-slate-500">Consultando o Open Data (pode levar alguns segundos)…</p>}

      {seq && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
          <h3 className="text-base font-semibold text-slate-900">{nomeMicro} depois do Faturado</h3>
          <p className="mt-1 text-sm text-slate-600">
            Clientes com Faturado de {diaBR(dados.inicio)} a {diaBR(dados.fim)} e quantos eventos de {nomeMicro} chegaram para cada um
            em até {dados.prazo} dias depois do Faturado.
            É por cliente: quem teve dois pedidos no período conta uma vez.
          </p>
          {dados.dias_ainda_abertos > 0 && (
            <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              Os Faturados dos últimos {dados.dias_ainda_abertos} dia(s) do período ainda podem receber {nomeMicro} (o primeiro costuma
              levar uns 3 dias): para esses o resultado é parcial e infla o “Nenhum”. Para um retrato fechado, termine o período 5 dias antes de hoje.
            </p>
          )}
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Clientes faturados</p><p className="text-xl font-semibold">{num(total)}</p></div>
            <div className="rounded-xl bg-rose-50 p-3"><p className="text-xs text-rose-700">Sem nenhum {nomeMicro}</p><p className="text-xl font-semibold text-rose-700">{num(seq.faixas['0'])} <span className="text-sm font-normal">({pct(seq.faixas['0'], total)})</span></p></div>
            <div className="rounded-xl bg-amber-50 p-3"><p className="text-xs text-amber-700">Só 1 {nomeMicro}</p><p className="text-xl font-semibold text-amber-700">{num(seq.faixas['1'])} <span className="text-sm font-normal">({pct(seq.faixas['1'], total)})</span></p></div>
            <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Tempo até o 1º (mediana)</p><p className="text-xl font-semibold">{seq.horas_ate_primeiro_mediana != null ? `${String(seq.horas_ate_primeiro_mediana).replace('.', ',')} h` : '—'}</p></div>
          </div>
          <div className="mt-5 space-y-2">
            {barras.map((b) => (
              <div key={b.k} className="flex items-center gap-3 text-sm">
                <span className="w-40 shrink-0 text-slate-600">{b.rotulo}</span>
                <div className="h-3 flex-1 overflow-hidden rounded-full bg-slate-100">
                  <div className={`h-full ${b.cor}`} style={{ width: total ? `${(100 * seq.faixas[b.k]) / total}%` : 0 }} />
                </div>
                <span className="w-32 shrink-0 text-right text-slate-700">{num(seq.faixas[b.k])} · {pct(seq.faixas[b.k], total)}</span>
              </div>
            ))}
          </div>
          <p className="mt-4 text-sm text-slate-600">
            <b>{num(seq.rajada)}</b> cliente(s) receberam 2 ou mais {nomeMicro} todos dentro de {seq.rajada_minutos} minutos (sinal de
            status chegando atrasados e juntos).
          </p>
          <div className="mt-4 space-y-3">
            <ListaContatos titulo={`Clientes sem nenhum ${nomeMicro}`} itens={seq.sem_microstatus} total={seq.faixas['0']} />
            <ListaContatos titulo={`Clientes com só 1 ${nomeMicro}`} itens={seq.so_um_microstatus} total={seq.faixas['1']} mostrarTempos />
            <ListaContatos titulo={`Clientes com ${nomeMicro} em rajada`} itens={seq.em_rajada} total={seq.rajada} mostrarTempos />
          </div>
        </section>
      )}

      {dados && <AtrasoEnvio atraso={dados.atraso} inicio={dados.inicio} fim={dados.fim} nomeMicro={nomeMicro} />}

      {dados && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
          <h3 className="text-base font-semibold text-slate-900">Eventos que chegaram de {diaBR(dados.inicio)} a {diaBR(dados.fim)}</h3>
          <p className="mt-1 text-xs text-slate-500">Nomes: {dados.fonte_nomes === 'api' ? 'cadastro de eventos da Emarsys' : 'lista fixa (a API da Emarsys não respondeu)'}. Em vermelho: sem chegar há mais tempo que o maior intervalo normal do evento no período. Clique numa linha para ver o gráfico por hora.</p>
          {tipo && (
            <div className="mt-4">
              <p className="mb-2 text-sm font-semibold text-slate-700">{tipo.nome || `Evento ${tipo.id}`} · por hora</p>
              <GraficoHoras tipo={tipo} inicio={dados.inicio} fim={dados.fim} />
            </div>
          )}
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr><th className="px-3 py-2">Evento</th><th className="px-3 py-2 text-right">ID</th><th className="px-3 py-2 text-right">Eventos</th><th className="px-3 py-2 text-right">Por dia</th><th className="px-3 py-2">Último</th><th className="px-3 py-2">Usado em</th></tr>
              </thead>
              {agrupar(dados.tipos).map((g) => (
              <tbody key={g.nome} className="divide-y divide-slate-100">
                <tr className="bg-slate-100/70">
                  <td className="px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-slate-600">{g.nome}</td>
                  <td className="px-3 py-1.5 text-right text-xs text-slate-500">{g.itens.length} evento(s)</td>
                  <td className="px-3 py-1.5 text-right text-xs font-semibold text-slate-700">{num(g.eventos)}</td>
                  <td className="px-3 py-1.5 text-right text-xs text-slate-600">{num(Math.round(g.eventos / diasNoPeriodo(dados.inicio, dados.fim)))}</td>
                  <td colSpan={2} />
                </tr>
                {g.itens.map((t) => (
                  <tr key={t.id} onClick={() => setTipoSel(t.id)}
                    className={`cursor-pointer hover:bg-slate-50 ${t.id === Number(tipoSel) ? 'bg-indigo-50' : ''}`}>
                    <td className="py-2 pl-6 pr-3 font-medium text-slate-800">{t.nome || '—'}</td>
                    <td className="px-3 py-2 text-right text-slate-500">{t.id}</td>
                    <td className="px-3 py-2 text-right">{num(t.eventos)}</td>
                    <td className="px-3 py-2 text-right">{num(Math.round(t.eventos / diasNoPeriodo(dados.inicio, dados.fim)))}</td>
                    <td className={`px-3 py-2 whitespace-nowrap ${dados.inclui_hoje && silencioAnormal(t, dados.inicio, dados.fim) ? 'font-semibold text-rose-700' : 'text-slate-600'}`}>
                      {dataHora(t.ultimo)}{dados.inclui_hoje ? ` · ${horasTexto(t.horas_sem_evento)}` : ''}
                    </td>
                    <td className="px-3 py-2"><Usos usos={t.usos} /></td>
                  </tr>
                ))}
              </tbody>
              ))}
            </table>
          </div>
        </section>
      )}

      <ConsultaEvento />
    </div>
  )
}
