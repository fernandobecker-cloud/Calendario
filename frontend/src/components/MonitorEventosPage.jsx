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
function silencioAnormal(tipo, dias) {
  const h = tipo.horas_sem_evento
  if (h == null || h < 2) return false
  const valores = horasDoPeriodo(dias).map((x) => tipo.por_hora[x] || 0)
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

// Lista as últimas `dias` x 24 horas (fuso do navegador = Brasília) no formato da API.
function horasDoPeriodo(dias) {
  const fim = new Date()
  fim.setMinutes(0, 0, 0)
  const lista = []
  for (let i = dias * 24 - 1; i >= 0; i -= 1) {
    const d = new Date(fim.getTime() - i * 3600 * 1000)
    const p = (n) => String(n).padStart(2, '0')
    lista.push(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:00`)
  }
  return lista
}

function GraficoHoras({ tipo, dias }) {
  const horas = useMemo(() => horasDoPeriodo(dias), [dias])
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
        <span>agora</span>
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

function AtrasoEnvio({ atraso, dias, nomeMicro }) {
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
        Cada {nomeMicro} que chegou nos últimos {dias} dias (menos o último dia, para dar tempo de o envio aparecer) e quanto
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

export default function MonitorEventosPage() {
  const [dias, setDias] = useState(7)
  const [espera, setEspera] = useState(5)
  const [dados, setDados] = useState(null)
  const [erro, setErro] = useState('')
  const [carregando, setCarregando] = useState(false)
  const [tipoSel, setTipoSel] = useState(null)

  const carregar = useCallback(async () => {
    setErro('')
    setCarregando(true)
    try {
      const res = await fetch(`/api/eventos-externos/monitor?dias=${dias}&espera=${espera}`)
      const json = await res.json().catch(() => null)
      if (!res.ok) throw new Error(extrairDetalheErro(json) || `Erro ${res.status}`)
      setDados(json)
      setTipoSel((s) => s ?? json.microstatus_id)
    } catch (e) {
      setErro(e.message)
    } finally {
      setCarregando(false)
    }
  }, [dias, espera])

  useEffect(() => { carregar() }, [carregar])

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
            Período
            <select value={dias} onChange={(e) => setDias(Number(e.target.value))} className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900">
              {[3, 7, 15, 30].map((d) => <option key={d} value={d}>Últimos {d} dias</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm text-slate-600">
            Prazo para chegar o Microstatus
            <select value={espera} onChange={(e) => setEspera(Number(e.target.value))} className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900">
              {[2, 3, 5, 7, 10].map((d) => <option key={d} value={d}>{d} dias depois do Faturado</option>)}
            </select>
          </label>
          <button type="button" onClick={carregar} disabled={carregando}
            className="rounded-lg bg-slate-900 px-5 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50">
            {carregando ? 'Consultando…' : 'Atualizar'}
          </button>
        </div>
        {erro && <p className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-700">{erro}</p>}
      </section>

      {carregando && !dados && <p className="text-sm text-slate-500">Consultando o Open Data (pode levar alguns segundos)…</p>}

      {seq && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
          <h3 className="text-base font-semibold text-slate-900">{nomeMicro} depois do Faturado</h3>
          <p className="mt-1 text-sm text-slate-600">
            Clientes com Faturado entre {dados.dias + dados.espera} e {dados.espera} dias atrás (assim todos já tiveram {dados.espera} dias
            para receber o transporte), e quantos eventos de {nomeMicro} chegaram para cada um em até {dados.prazo} dias.
            É por cliente: quem teve dois pedidos no período conta uma vez.
          </p>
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

      {dados && <AtrasoEnvio atraso={dados.atraso} dias={dados.dias} nomeMicro={nomeMicro} />}

      {dados && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
          <h3 className="text-base font-semibold text-slate-900">Eventos que chegaram nos últimos {dados.dias} dias</h3>
          <p className="mt-1 text-xs text-slate-500">Nomes: {dados.fonte_nomes === 'api' ? 'cadastro de eventos da Emarsys' : 'lista fixa (a API da Emarsys não respondeu)'}. Em vermelho: sem chegar há mais tempo que o maior intervalo normal do evento no período. Clique numa linha para ver o gráfico por hora.</p>
          {tipo && (
            <div className="mt-4">
              <p className="mb-2 text-sm font-semibold text-slate-700">{tipo.nome || `Evento ${tipo.id}`} · por hora</p>
              <GraficoHoras tipo={tipo} dias={dados.dias} />
            </div>
          )}
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr><th className="px-3 py-2">Evento</th><th className="px-3 py-2 text-right">ID</th><th className="px-3 py-2 text-right">Eventos</th><th className="px-3 py-2 text-right">Por dia</th><th className="px-3 py-2">Último</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {dados.tipos.map((t) => (
                  <tr key={t.id} onClick={() => setTipoSel(t.id)}
                    className={`cursor-pointer hover:bg-slate-50 ${t.id === Number(tipoSel) ? 'bg-indigo-50' : ''}`}>
                    <td className="px-3 py-2 font-medium text-slate-800">{t.nome || '—'}</td>
                    <td className="px-3 py-2 text-right text-slate-500">{t.id}</td>
                    <td className="px-3 py-2 text-right">{num(t.eventos)}</td>
                    <td className="px-3 py-2 text-right">{num(Math.round(t.eventos / dados.dias))}</td>
                    <td className={`px-3 py-2 whitespace-nowrap ${silencioAnormal(t, dados.dias) ? 'font-semibold text-rose-700' : 'text-slate-600'}`}>
                      {dataHora(t.ultimo)} · {horasTexto(t.horas_sem_evento)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  )
}
