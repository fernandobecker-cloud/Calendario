import { useCallback, useEffect, useState } from 'react'
import { DiagnosticoFilas } from './CatalogoAgentePage'

// Painel das filas de atendimento na Omnichat, lojas por regional.
// - Link dos gerentes, sem login (/filas/<chave>): só as lojas.
// - Aba Filas do portal (admin): o mesmo painel com o televendas e o diagnóstico.
// Atualiza sozinho.

const ATUALIZA_MS = 30000
// Destaque: fila ou espera acima disso pede atenção do gerente.
const ALERTA_FILA = 5
const ALERTA_ESPERA_MIN = 15

function min(valor) {
  if (valor === null || valor === undefined) return '–'
  if (valor < 1) return '< 1 min'
  if (valor >= 60) return `${Math.floor(valor / 60)}h${String(Math.round(valor % 60)).padStart(2, '0')}`
  return `${Math.round(valor)} min`
}

function hora(iso) {
  if (!iso) return '–'
  return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function emAlerta(d) {
  return d.na_fila >= ALERTA_FILA || d.espera_mais_antiga_min >= ALERTA_ESPERA_MIN
}

function Numero({ rotulo, valor, destaque, detalhe }) {
  return (
    <div className="min-w-[110px] flex-1">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{rotulo}</p>
      <p className={`mt-1 text-2xl font-semibold tabular-nums ${destaque ? 'text-rose-600' : 'text-slate-900'}`}>{valor}</p>
      {detalhe && <p className="text-xs text-slate-500">{detalhe}</p>}
    </div>
  )
}

// Mkt = respondeu a uma campanha com WMKT no nome; orgânico = o resto (bot principal,
// mensagens automáticas). Só aparece quando a Omnichat manda o evento "Resposta de campanha".
function origens(d) {
  if (!d.entraram_campanha && !d.entraram_organico) return null
  return `${d.entraram_campanha || 0} mkt · ${d.entraram_organico || 0} orgânico`
}

function Resumo({ titulo, subtitulo, dados }) {
  const alerta = emAlerta(dados)
  return (
    <div className={`rounded-2xl border bg-white p-5 shadow-sm ${alerta ? 'border-rose-300' : 'border-slate-200'}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold text-slate-900">{titulo}</h2>
        {subtitulo && <span className="text-sm text-slate-500">{subtitulo}</span>}
      </div>
      <div className="mt-4 flex flex-wrap gap-4">
        <Numero rotulo="Na fila agora" valor={dados.na_fila} destaque={dados.na_fila >= ALERTA_FILA} />
        <Numero rotulo="Espera mais antiga" valor={dados.na_fila ? min(dados.espera_mais_antiga_min) : '–'}
          destaque={dados.espera_mais_antiga_min >= ALERTA_ESPERA_MIN} />
        <Numero rotulo="Entraram hoje" valor={dados.entraram_hoje} detalhe={origens(dados)} />
        <Numero rotulo="Atendidos hoje" valor={dados.atendidos_hoje} />
        <Numero rotulo="Espera média" valor={min(dados.espera_media_min)} />
        <Numero rotulo="Saíram sem atendimento" valor={dados.sem_atendimento_hoje} />
      </div>
    </div>
  )
}

function Regional({ reg, aberta, alternar }) {
  const alerta = reg.lojas.some(emAlerta)
  return (
    <section className={`rounded-2xl border bg-white shadow-sm ${alerta ? 'border-rose-300' : 'border-slate-200'}`}>
      <button type="button" onClick={alternar} className="flex w-full flex-wrap items-center justify-between gap-3 p-5 text-left">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            {reg.regional}
          </h2>
          <p className="text-sm text-slate-500">{reg.lojas.length} lojas</p>
        </div>
        <div className="flex flex-wrap items-center gap-5 text-sm">
          <span>Na fila: <strong className={`tabular-nums ${reg.total.na_fila >= ALERTA_FILA ? 'text-rose-600' : 'text-slate-900'}`}>{reg.total.na_fila}</strong></span>
          <span>Atendidos hoje: <strong className="tabular-nums text-slate-900">{reg.total.atendidos_hoje}</strong></span>
          <span>Espera média: <strong className="text-slate-900">{min(reg.total.espera_media_min)}</strong></span>
          <span className="text-slate-400">{aberta ? '▲' : '▼'}</span>
        </div>
      </button>
      {aberta && (
        <div className="overflow-x-auto border-t border-slate-100">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2">Loja</th>
                <th className="px-3 py-2 text-right">Na fila</th>
                <th className="px-3 py-2 text-right">Espera mais antiga</th>
                <th className="px-3 py-2 text-right">Entraram hoje</th>
                <th className="px-3 py-2 text-right">Atendidos</th>
                <th className="px-3 py-2 text-right">Espera média</th>
                <th className="px-3 py-2 text-right">Sem atendimento</th>
                <th className="px-4 py-2 text-right">Atendimento médio</th>
              </tr>
            </thead>
            <tbody>
              {reg.lojas.map((l) => (
                <tr key={l.filial} className={`border-t border-slate-100 ${emAlerta(l) ? 'bg-rose-50' : ''} ${l.na_omnichat ? '' : 'text-slate-400'}`}>
                  <td className="px-4 py-2">
                    <span className="mr-2 inline-block w-9 tabular-nums text-slate-500">{l.filial}</span>
                    <span className="font-medium text-slate-800">{l.loja}</span>
                  </td>
                  <td className={`px-3 py-2 text-right tabular-nums font-semibold ${l.na_fila >= ALERTA_FILA ? 'text-rose-600' : ''}`}>{l.na_fila}</td>
                  <td className={`px-3 py-2 text-right tabular-nums ${l.espera_mais_antiga_min >= ALERTA_ESPERA_MIN ? 'font-semibold text-rose-600' : ''}`}>
                    {l.na_fila ? min(l.espera_mais_antiga_min) : '–'}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {l.entraram_hoje}
                    {origens(l) && <span className="block whitespace-nowrap text-xs text-indigo-600">{origens(l)}</span>}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{l.atendidos_hoje}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{min(l.espera_media_min)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{l.sem_atendimento_hoje}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{min(l.atendimento_medio_min)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

function Campo({ rotulo, valor, onChange, sufixo }) {
  return (
    <label className="text-sm text-slate-600">
      <span className="block text-xs font-medium uppercase tracking-wide text-slate-500">{rotulo}</span>
      <span className="mt-1 flex items-center gap-2">
        <input type="number" min="0" value={valor} onChange={(e) => onChange(e.target.value)}
          className="w-20 rounded-lg border border-slate-300 px-2 py-1.5 text-sm" />
        {sufixo && <span className="text-xs text-slate-500">{sufixo}</span>}
      </span>
    </label>
  )
}

// Aba Filas (admin): regras dos avisos de fila alta no Teams.
function AlertasTeams() {
  const [dados, setDados] = useState(null)
  const [form, setForm] = useState(null)
  const [msg, setMsg] = useState({ erro: '', ok: '' })
  const [ocupado, setOcupado] = useState(false)
  const [filialTeste, setFilialTeste] = useState('')

  const aplicar = (payload) => {
    setDados(payload)
    setForm({ ...payload.config })
  }

  const chamar = async (metodo, url, corpo) => {
    setOcupado(true)
    setMsg({ erro: '', ok: '' })
    try {
      const res = await fetch(url, {
        method: metodo,
        headers: corpo ? { 'Content-Type': 'application/json' } : undefined,
        body: corpo ? JSON.stringify(corpo) : undefined,
      })
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(payload?.detail || `Erro ${res.status}`)
      return payload
    } catch (err) {
      setMsg({ erro: err instanceof Error ? err.message : 'Falhou.', ok: '' })
      return null
    } finally {
      setOcupado(false)
    }
  }

  useEffect(() => {
    chamar('GET', '/api/agente-ia/fila/alertas').then((p) => p && aplicar(p))
  }, [])

  if (!form) return msg.erro ? <p className="text-sm text-rose-700">{msg.erro}</p> : null
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))

  const salvar = async () => {
    const p = await chamar('PUT', '/api/agente-ia/fila/alertas', form)
    if (p) { aplicar(p); setMsg({ erro: '', ok: 'Alertas salvos.' }) }
  }
  const testar = async () => {
    const p = await chamar('POST', '/api/agente-ia/fila/alertas/teste')
    if (p) setMsg({ erro: p.erros.join(' · '), ok: p.enviados.length ? `Teste enviado para: ${p.enviados.join(', ')}.` : '' })
  }
  const testarMarcacao = async () => {
    const p = await chamar('POST', `/api/agente-ia/fila/alertas/teste-marcacao/${encodeURIComponent(filialTeste.trim())}`)
    if (p) setMsg({ erro: p.erros.join(' · '), ok: p.enviados.length ? `Teste de marcação enviado para o canal ${p.enviados[0]}.` : '' })
  }
  const statusAgora = async () => {
    const p = await chamar('POST', '/api/agente-ia/fila/alertas/status')
    if (p) setMsg({ erro: p.erros.join(' · '), ok: p.enviados.length ? 'Status enviado para o canal geral.' : '' })
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Alertas de fila alta no Teams</h2>
          <p className="text-sm text-slate-500">
            Canais configurados: {dados.canais.length ? dados.canais.join(', ') : 'nenhum (TEAMS_WEBHOOK_URL no Render do portal)'}
            {dados.lojas_em_alerta.length > 0 && ` · em alerta agora: ${dados.lojas_em_alerta.join(', ')}`}
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm font-medium text-slate-800">
          <input type="checkbox" checked={!!form.ativo} onChange={(e) => set('ativo')(e.target.checked)} className="h-4 w-4" />
          Alertas ligados
        </label>
      </div>
      <div className="mt-4 flex flex-wrap items-end gap-5">
        <Campo rotulo="Na fila" valor={form.limite_fila} onChange={set('limite_fila')} sufixo="ou mais clientes" />
        <Campo rotulo="Ou espera" valor={form.limite_espera_min} onChange={set('limite_espera_min')} sufixo="min ou mais" />
        <Campo rotulo="Repetir a cada" valor={form.intervalo_min} onChange={set('intervalo_min')} sufixo="min, se continuar" />
        <Campo rotulo="Das" valor={form.hora_inicio} onChange={set('hora_inicio')} sufixo="h" />
        <Campo rotulo="Até" valor={form.hora_fim} onChange={set('hora_fim')} sufixo="h" />
        <div className="flex gap-2">
          <button type="button" disabled={ocupado} onClick={salvar}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">Salvar</button>
          <button type="button" disabled={ocupado || !dados.canais.length} onClick={testar}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 disabled:opacity-50">Enviar teste</button>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm text-slate-800">
          <input type="checkbox" checked={!!form.status_hora} onChange={(e) => set('status_hora')(e.target.checked)} className="h-4 w-4" />
          Status geral de hora em hora no canal geral (no horário acima; salve para valer)
        </label>
        <button type="button" disabled={ocupado || !dados.canais.includes('geral')} onClick={statusAgora}
          className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 disabled:opacity-50">Enviar status agora</button>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm text-slate-800">
          <input type="checkbox" checked={!!form.marcar_gerentes} onChange={(e) => set('marcar_gerentes')(e.target.checked)} className="h-4 w-4" />
          Marcar (@) gerente e subgerente da loja no alerta (gerente{'{filial}'}@ e subgerente{'{filial}'}@iplace.com.br)
        </label>
        <input value={filialTeste} onChange={(e) => setFilialTeste(e.target.value)} placeholder="nº da filial"
          className="w-28 rounded-lg border border-slate-300 px-2 py-1.5 text-sm" />
        <button type="button" disabled={ocupado || !filialTeste.trim() || !dados.canais.length} onClick={testarMarcacao}
          className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 disabled:opacity-50">Testar marcação</button>
      </div>
      <p className="mt-2 text-xs text-slate-500">
        Use 0 para ignorar um dos limites. O alerta de uma loja vai para o canal da regional dela (TEAMS_WEBHOOK_R1 a R7); regional sem canal próprio cai no canal geral. O horário (Das/Até) também vale para a espera: quem entra na fila fora dele conta espera só a partir da abertura.
      </p>
      {msg.ok && <p className="mt-3 rounded-lg bg-emerald-50 px-4 py-2 text-sm text-emerald-700">{msg.ok}</p>}
      {msg.erro && <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-700">{msg.erro}</p>}
      {dados.ultimo_erro && <p className="mt-2 text-xs text-rose-600">Último erro: {dados.ultimo_erro}</p>}
      {dados.enviados.length > 0 && (
        <details className="mt-3 text-xs text-slate-600">
          <summary className="cursor-pointer">Últimos avisos enviados ({dados.enviados.length})</summary>
          <ul className="mt-2 space-y-1">
            {dados.enviados.map((e, i) => (
              <li key={i}>{hora(e.em)} · {e.canal} · {e.lojas.join(', ')}{e.erro ? ` · erro: ${e.erro}` : ''}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

function hojeISO() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function pct(parte, todo) {
  if (!todo || parte === null || parte === undefined) return ''
  return `${((parte / todo) * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`
}

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 })

function dataBR(iso) {
  return iso ? iso.split('-').reverse().join('/') : ''
}

function num(v) {
  return v === null || v === undefined ? '–' : v.toLocaleString('pt-BR')
}

// Funil das campanhas de WhatsApp: enviadas/entregues/lidas vêm da API de campanhas da
// Omnichat; "responderam" é o webhook "Resposta de campanha" (cai no Whizz) e "foram para
// humano" é quem, até 24 h depois da resposta, foi encaminhado para um time (televendas ou loja).
function FunilCampanhas() {
  const [inicio, setInicio] = useState(hojeISO())
  const [fim, setFim] = useState(hojeISO())
  const [soMkt, setSoMkt] = useState(true)
  const [dados, setDados] = useState(null)
  const [erro, setErro] = useState('')
  const [carregando, setCarregando] = useState(false)
  // Pedidos e receita: consulta pesada (pedidos da Emarsys), só quando pedir.
  const [receita, setReceita] = useState(null)
  const [erroReceita, setErroReceita] = useState('')
  const [calculando, setCalculando] = useState(false)

  useEffect(() => { setReceita(null); setErroReceita('') }, [inicio, fim, soMkt])

  const carregar = useCallback(async () => {
    setCarregando(true)
    setErro('')
    try {
      const res = await fetch(`/api/agente-ia/fila/campanhas?inicio=${inicio}&fim=${fim}`)
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(payload?.detail || `Erro ${res.status}`)
      setDados(payload)
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Falhou.')
    } finally {
      setCarregando(false)
    }
  }, [inicio, fim])

  useEffect(() => { carregar() }, [carregar])

  const linhas = (dados?.campanhas || []).filter((c) => !soMkt || c.marketing)
  const total = linhas.reduce((t, c) => {
    for (const k of ['enviadas', 'entregues', 'lidas', 'erro', 'responderam', 'humano', 'televendas', 'lojas']) {
      t[k] += c[k] || 0
    }
    return t
  }, { enviadas: 0, entregues: 0, lidas: 0, erro: 0, responderam: 0, humano: 0, televendas: 0, lojas: 0 })

  const calcularReceita = async () => {
    const campanhas = linhas.filter((c) => c.nome).map((c) => ({ id: c.id || null, nome: c.nome }))
    if (!campanhas.length) return
    setCalculando(true)
    setErroReceita('')
    try {
      const res = await fetch('/api/agente-ia/fila/campanhas/receita', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inicio, fim, campanhas }),
      })
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(payload?.detail || `Erro ${res.status}`)
      setReceita(payload)
    } catch (err) {
      setErroReceita(err instanceof Error ? err.message : 'Falhou.')
    } finally {
      setCalculando(false)
    }
  }
  const daCampanha = (c) => receita?.campanhas?.[c.nome]
  const totalReceita = receita
    ? linhas.reduce((t, c) => {
      const r = daCampanha(c)
      return { pedidos: t.pedidos + (r?.pedidos || 0), receita: t.receita + (r?.receita || 0) }
    }, { pedidos: 0, receita: 0 })
    : null

  const td = 'px-2 py-1.5 text-right tabular-nums'
  const sub = (texto) => texto && <span className="block text-[11px] text-slate-400">{texto}</span>

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Campanhas de WhatsApp</h2>
          <p className="text-sm text-slate-500">Enviadas → responderam (Whizz) → foram para atendimento humano</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <input type="date" value={inicio} max={fim} onChange={(e) => setInicio(e.target.value)}
            className="rounded-lg border border-slate-300 px-2 py-1" />
          <span className="text-slate-400">até</span>
          <input type="date" value={fim} min={inicio} onChange={(e) => setFim(e.target.value)}
            className="rounded-lg border border-slate-300 px-2 py-1" />
          <label className="flex items-center gap-1 text-slate-600">
            <input type="checkbox" checked={soMkt} onChange={(e) => setSoMkt(e.target.checked)} /> só WMKT
          </label>
          <button type="button" onClick={carregar} disabled={carregando}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1 text-slate-700 hover:bg-slate-100 disabled:opacity-50">
            {carregando ? 'Carregando...' : 'Atualizar'}
          </button>
          <button type="button" onClick={calcularReceita} disabled={calculando || !dados || linhas.length === 0}
            className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1 text-emerald-800 hover:bg-emerald-100 disabled:opacity-50">
            {calculando ? 'Calculando (até 1 min)...' : 'Calcular pedidos e receita'}
          </button>
        </div>
      </div>

      {erro && <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{erro}</p>}
      {erroReceita && <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{erroReceita}</p>}
      {receita && (
        <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600">
          Pedidos e receita: compras em até {receita.janela_dias} dias depois do envio, mesma regra da apuração NPI.
          {receita.ultimo_pedido
            ? ` A Emarsys tem pedidos até ${dataBR(receita.ultimo_pedido)}: envios mais recentes ainda vão ganhar receita.`
            : ' A Emarsys ainda não tem pedidos para esse período.'}
        </p>
      )}
      {dados?.aviso_envios && (
        <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Sem os números de envio da Omnichat: {dados.aviso_envios}
        </p>
      )}

      {dados && (
        <>
          <div className="mt-4 flex flex-wrap gap-4">
            <Numero rotulo="Enviadas" valor={num(total.enviadas)}
              detalhe={total.enviadas ? `${num(total.entregues)} entregues · ${num(total.lidas)} lidas` : null} />
            <Numero rotulo="Responderam (Whizz)" valor={num(total.responderam)}
              detalhe={pct(total.responderam, total.entregues) && `${pct(total.responderam, total.entregues)} das entregues`} />
            <Numero rotulo="Foram para humano" valor={num(total.humano)}
              detalhe={total.responderam ? `${pct(total.humano, total.responderam)} de quem respondeu` : null} />
            <Numero rotulo="Televendas · lojas" valor={`${num(total.televendas)} · ${num(total.lojas)}`} />
            {totalReceita && (
              <Numero rotulo="Pedidos · receita" valor={`${num(totalReceita.pedidos)} · ${brl.format(totalReceita.receita)}`}
                detalhe={totalReceita.pedidos ? `ticket médio ${brl.format(totalReceita.receita / totalReceita.pedidos)}` : null} />
            )}
          </div>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[960px] text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-2 py-1.5">Campanha</th>
                  <th className="px-2 py-1.5 text-right">Enviadas</th>
                  <th className="px-2 py-1.5 text-right">Entregues</th>
                  <th className="px-2 py-1.5 text-right">Lidas</th>
                  <th className="px-2 py-1.5 text-right">Responderam</th>
                  <th className="px-2 py-1.5 text-right">Para humano</th>
                  <th className="px-2 py-1.5 text-right">Televendas</th>
                  <th className="px-2 py-1.5 text-right">Lojas</th>
                  {receita && <th className="px-2 py-1.5 text-right">Pedidos</th>}
                  {receita && <th className="px-2 py-1.5 text-right">Receita</th>}
                </tr>
              </thead>
              <tbody>
                {linhas.length === 0 && (
                  <tr><td colSpan={receita ? 10 : 8} className="px-2 py-3 text-center text-slate-400">Nenhuma campanha no período.</td></tr>
                )}
                {linhas.map((c) => (
                  <tr key={`${c.id}-${c.nome}`} className="border-t border-slate-100">
                    <td className="px-2 py-1.5">
                      {c.nome || c.id}
                      {c.enviadas === null && sub('criada antes do período: só as respostas')}
                      {(() => {
                        const outros = (daCampanha(c)?.templates || []).filter((t) => t !== c.nome)
                        return outros.length ? sub(`template: ${outros.join(', ')}`) : null
                      })()}
                    </td>
                    <td className={td}>{num(c.enviadas)}{c.erro ? sub(`${num(c.erro)} erro`) : null}</td>
                    <td className={td}>{num(c.entregues)}{sub(pct(c.entregues, c.enviadas))}</td>
                    <td className={td}>{num(c.lidas)}{sub(pct(c.lidas, c.entregues))}</td>
                    <td className={td}>{num(c.responderam)}{sub(pct(c.responderam, c.entregues))}</td>
                    <td className={td}>{num(c.humano)}{sub(pct(c.humano, c.responderam))}</td>
                    <td className={td}>{num(c.televendas)}</td>
                    <td className={td}>{num(c.lojas)}</td>
                    {receita && <td className={td}>{num(daCampanha(c)?.pedidos || 0)}</td>}
                    {receita && (
                      <td className={td}>
                        {brl.format(daCampanha(c)?.receita || 0)}
                        {daCampanha(c)?.pedidos ? sub(`${pct(daCampanha(c).pedidos, c.entregues) || ''} conv.`) : null}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
              {linhas.length > 0 && (
                <tfoot>
                  <tr className="border-t-2 border-slate-300 bg-slate-50 font-semibold text-slate-800">
                    <td className="px-2 py-1.5">Total ({linhas.length} campanhas)</td>
                    <td className={td}>{num(total.enviadas)}{total.erro ? sub(`${num(total.erro)} erro`) : null}</td>
                    <td className={td}>{num(total.entregues)}{sub(pct(total.entregues, total.enviadas))}</td>
                    <td className={td}>{num(total.lidas)}{sub(pct(total.lidas, total.entregues))}</td>
                    <td className={td}>{num(total.responderam)}{sub(pct(total.responderam, total.entregues))}</td>
                    <td className={td}>{num(total.humano)}{sub(pct(total.humano, total.responderam))}</td>
                    <td className={td}>{num(total.televendas)}</td>
                    <td className={td}>{num(total.lojas)}</td>
                    {totalReceita && <td className={td}>{num(totalReceita.pedidos)}</td>}
                    {totalReceita && (
                      <td className={td}>
                        {brl.format(totalReceita.receita)}
                        {totalReceita.pedidos ? sub(`${pct(totalReceita.pedidos, total.entregues)} conv.`) : null}
                      </td>
                    )}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          <p className="mt-3 text-xs text-slate-400">
            Envios: campanhas criadas no período, números da Omnichat. Responderam: clientes (por telefone) que responderam à
            campanha no período. Para humano: desses, os encaminhados para um time do televendas ou de loja até 24 h depois
            da resposta. Respostas e encaminhamentos só existem desde que o webhook da Omnichat foi ligado. Pedidos e
            receita: pedidos da Emarsys de quem recebeu a campanha e comprou em até 7 dias; se recebeu mais de uma, vale a
            última antes da compra (mesma regra e mesmos envios da aba Resultados NPI).
          </p>
        </>
      )}
    </section>
  )
}

export default function FilasPage({ chave, admin = false }) {
  const [dados, setDados] = useState(null)
  const [erro, setErro] = useState('')
  const [abertas, setAbertas] = useState({})

  const carregar = useCallback(async () => {
    try {
      const url = admin ? '/api/agente-ia/fila/painel' : `/api/publico/filas?chave=${encodeURIComponent(chave)}`
      const res = await fetch(url)
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(payload?.detail || `Erro ${res.status}`)
      setDados(payload)
      setErro('')
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Não consegui atualizar o painel.')
    }
  }, [chave, admin])

  useEffect(() => {
    if (!admin) document.title = 'Filas de atendimento · iPlace'
    carregar()
    const id = setInterval(carregar, ATUALIZA_MS)
    return () => clearInterval(id)
  }, [carregar])

  const zerar = async () => {
    if (!window.confirm('Zerar o painel das filas e começar a contar a partir de agora?\n\n'
      + 'Vale para a aba Filas, o link dos gerentes e a fila do televendas da Ana. O histórico no BigQuery é mantido.')) return
    try {
      const res = await fetch('/api/agente-ia/fila/zerar', { method: 'POST' })
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(payload?.detail || `Erro ${res.status}`)
      if (!payload.agente_zerado) setErro('Painel zerado, mas a API do agente não respondeu: a fila do televendas recomeça só no próximo reinício dela.')
      carregar()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Não consegui zerar.')
    }
  }

  const todasAbertas = dados && dados.regionais.every((r) => abertas[r.regional] !== false)

  return (
    <div className={admin ? '' : 'min-h-screen bg-slate-50'}>
      <div className={`mx-auto max-w-7xl space-y-5 ${admin ? 'px-4 py-8 md:px-6 lg:px-8' : 'px-4 py-6 md:px-6'}`}>
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold text-slate-900">Filas de atendimento</h1>
            <p className="text-sm text-slate-500">
              {admin ? 'Lojas e televendas' : 'Lojas'} na Omnichat · atualiza sozinho a cada 30 s · números de hoje
            </p>
          </div>
          <div className="text-right text-sm text-slate-500">
            {dados && <p>Atualizado às {hora(dados.atualizado_em)}</p>}
            {dados?.ultimo_evento_em && <p className="text-xs">Último evento da Omnichat às {hora(dados.ultimo_evento_em)}</p>}
            {dados?.contando_desde && (
              <p className="text-xs">Contando desde {new Date(dados.contando_desde).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</p>
            )}
            {admin && (
              <button type="button" onClick={zerar}
                className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1 text-xs text-slate-700 hover:bg-slate-100">
                Zerar e começar agora
              </button>
            )}
          </div>
        </header>

        {erro && (
          <p className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {erro}{dados ? ' Mostrando a última atualização.' : ''}
          </p>
        )}
        {!dados && !erro && <p className="text-sm text-slate-400">Carregando...</p>}

        {dados && (
          <>
            {admin && dados.link_filas && (
              <p className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600">
                Link dos gerentes (só lojas, sem o televendas):{' '}
                <a href={dados.link_filas} target="_blank" rel="noreferrer" className="break-all text-indigo-700 underline">{dados.link_filas}</a>
              </p>
            )}
            <div className={`grid gap-4 ${'televendas' in dados ? 'lg:grid-cols-2' : ''}`}>
              {'televendas' in dados && (dados.televendas ? (
                <Resumo titulo="Televendas" dados={dados.televendas} />
              ) : (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-5 text-sm text-slate-500">
                  <h2 className="text-lg font-semibold text-slate-900">Televendas</h2>
                  <p className="mt-2">Escolha o time do televendas na aba Catálogo do Agente (painel Televendas).</p>
                </div>
              ))}
              <Resumo titulo="Todas as lojas" subtitulo={`${dados.regionais.length} regionais`} dados={dados.total_lojas} />
            </div>

            {[['Televendas', dados.televendas], ['Lojas', dados.total_lojas]]
              .filter(([, d]) => Object.keys(d?.campanhas || {}).length > 0)
              .map(([titulo, d]) => (
                <p key={titulo} className="rounded-xl border border-indigo-100 bg-indigo-50 px-4 py-3 text-sm text-indigo-900">
                  <span className="font-medium">{titulo} — vieram de campanhas de mkt hoje: </span>
                  {Object.entries(d.campanhas).sort((a, b) => b[1] - a[1])
                    .map(([nome, n]) => `${nome} (${n})`).join(' · ')}
                </p>
              ))}

            <div className="flex items-center justify-between">
              <p className="text-xs text-slate-500">
                Em vermelho: {ALERTA_FILA} ou mais clientes na fila, ou alguém esperando há {ALERTA_ESPERA_MIN} min ou mais.
                Lojas em cinza ainda não receberam atendimento pela Omnichat hoje.
              </p>
              <button
                type="button"
                onClick={() => setAbertas(Object.fromEntries(dados.regionais.map((r) => [r.regional, !todasAbertas])))}
                className="shrink-0 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-100"
              >
                {todasAbertas ? 'Recolher todas' : 'Abrir todas'}
              </button>
            </div>

            <div className="space-y-4">
              {dados.regionais.map((reg) => (
                <Regional
                  key={reg.regional}
                  reg={reg}
                  aberta={abertas[reg.regional] !== false}
                  alternar={() => setAbertas((a) => ({ ...a, [reg.regional]: a[reg.regional] === false }))}
                />
              ))}
            </div>
            <p className="pb-4 text-xs text-slate-400">
              Fila = cliente encaminhado para o time da loja e ainda não pego por um vendedor. Espera = tempo entre entrar
              no time e ser pego. Esperas acima de 2 h saem da conta.
            </p>
            {admin && <FunilCampanhas />}
            {admin && <AlertasTeams />}
            {admin && <DiagnosticoFilas />}
          </>
        )}
      </div>
    </div>
  )
}
