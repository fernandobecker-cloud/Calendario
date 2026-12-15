import { useEffect, useState } from 'react'
import { extrairDetalheErro } from './sacUtils'

// Relatório da Apple (aba CRM do "FY26 Report Campaign Template") por datas, na aba Adm.
// Não depende dos períodos da aba Resultados NPI; a receita usa a mesma regra de lá.

const brl = (v) => (v == null || isNaN(Number(v)) ? '-' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }))
const diaBR = (iso) => (iso || '').split('-').reverse().join('/')

function mesAnterior() {
  const hoje = new Date()
  const ini = new Date(hoje.getFullYear(), hoje.getMonth() - 1, 1)
  const fim = new Date(hoje.getFullYear(), hoje.getMonth(), 0)
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return [iso(ini), iso(fim)]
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

export default function RelatorioApplePage() {
  const [padraoIni, padraoFim] = mesAnterior()
  const [inicio, setInicio] = useState(padraoIni)
  const [fim, setFim] = useState(padraoFim)
  const [janelaDias, setJanelaDias] = useState(7)
  const [templates, setTemplates] = useState({ carregando: false, erro: '', itens: [] })
  const [marcados, setMarcados] = useState(() => new Set())
  const [gerando, setGerando] = useState(false)
  const [erro, setErro] = useState('')
  const [resultado, setResultado] = useState(null)

  // Templates da Omni com envio nas datas escolhidas: todos marcados (desmarque testes).
  useEffect(() => {
    if (!inicio || !fim || inicio > fim) return
    let vivo = true
    const t = setTimeout(() => {
      setTemplates({ carregando: true, erro: '', itens: [] })
      fetch(`/api/relatorio-apple/templates?${new URLSearchParams({ inicio, fim })}`)
        .then(async (res) => {
          const p = await res.json().catch(() => null)
          if (!res.ok) throw new Error(extrairDetalheErro(p) || `Erro ${res.status}`)
          if (!vivo) return
          setTemplates({ carregando: false, erro: '', itens: p.items || [] })
          setMarcados(new Set((p.items || []).map((i) => i.template_title)))
        })
        .catch((e) => vivo && setTemplates({ carregando: false, erro: e.message, itens: [] }))
    }, 400)
    return () => { vivo = false; clearTimeout(t) }
  }, [inicio, fim])

  const alternar = (titulo) => setMarcados((prev) => {
    const next = new Set(prev)
    if (next.has(titulo)) next.delete(titulo)
    else next.add(titulo)
    return next
  })

  const gerar = async () => {
    setGerando(true)
    setErro('')
    setResultado(null)
    try {
      const res = await fetch('/api/relatorio-apple/periodo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inicio, fim, janela_dias: janelaDias, template_titles: [...marcados] }),
      })
      const p = await res.json().catch(() => null)
      if (!res.ok) throw new Error(extrairDetalheErro(p) || `Erro ${res.status}`)
      setResultado(p)
    } catch (e) {
      setErro(e.message)
    } finally {
      setGerando(false)
    }
  }

  const totais = (resultado?.linhas || []).reduce((t, l) => ({
    apple: t.apple + (l.T_receita_apple || 0),
    outros: t.outros + (l.V_receita_nao_apple || 0),
    invest: t.invest + (l.AA_investimento || 0),
  }), { apple: 0, outros: 0, invest: 0 })

  // Quebra por canal e plataforma (o WhatsApp nativo da Emarsys separado do da Omni).
  const ROTULO_CANAL = { email: 'E-mail', sms: 'SMS', whatsapp_nativo: 'WhatsApp nativo (Emarsys)', whatsapp_omni: 'WhatsApp Omni', rcs: 'RCS', web_push: 'Web Push' }
  const porCanal = Object.values((resultado?.linhas || []).reduce((acc, l) => {
    const c = acc[l.canal] || (acc[l.canal] = { canal: l.canal, disparos: 0, envios: 0, receita: 0, invest: 0 })
    c.disparos += 1
    c.envios += l.J_envios || 0
    c.receita += (l.T_receita_apple || 0) + (l.V_receita_nao_apple || 0)
    c.invest += l.AA_investimento || 0
    return acc
  }, {})).sort((a, b) => b.receita - a.receita)

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
        <h2 className="text-lg font-semibold text-slate-900">Relatório Apple</h2>
        <p className="mt-1 text-sm text-slate-600">
          Aba CRM do “FY26 Report Campaign Template”: uma linha por disparo (e-mail, SMS, WhatsApp, RCS, Web Push e WhatsApp da Omni)
          feito entre as datas escolhidas. A receita conta as compras em até {janelaDias} dias depois do disparo, mesmo que caiam
          depois da data final (mesma regra da aba Resultados NPI).
        </p>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-sm text-slate-600">
            Data inicial
            <input type="date" value={inicio} max={fim} onChange={(e) => setInicio(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900" />
          </label>
          <label className="flex flex-col gap-1 text-sm text-slate-600">
            Data final
            <input type="date" value={fim} min={inicio} onChange={(e) => setFim(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900" />
          </label>
          <label className="flex flex-col gap-1 text-sm text-slate-600">
            Janela de atribuição
            <select value={janelaDias} onChange={(e) => setJanelaDias(Number(e.target.value))}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900">
              {[1, 3, 5, 7, 10, 15, 30].map((d) => <option key={d} value={d}>{d} dia{d > 1 ? 's' : ''}</option>)}
            </select>
          </label>
          <button type="button" onClick={gerar} disabled={gerando || templates.carregando || inicio > fim}
            className="rounded-lg bg-slate-900 px-5 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50">
            {gerando ? 'Gerando (pode levar 1-2 min)…' : 'Gerar relatório'}
          </button>
        </div>
        <p className="mt-2 text-xs text-slate-500">Até 186 dias por relatório.</p>

        <div className="mt-5">
          <p className="text-sm font-semibold text-slate-700">
            Templates da Omni com envio no período <span className="font-normal text-slate-500">({marcados.size} de {templates.itens.length} marcados; desmarque testes)</span>
          </p>
          {templates.carregando ? (
            <p className="mt-2 text-xs text-slate-400">Buscando templates…</p>
          ) : templates.erro ? (
            <p className="mt-2 text-xs text-rose-600">{templates.erro}</p>
          ) : !templates.itens.length ? (
            <p className="mt-2 text-xs text-slate-400">Nenhum envio da Omni nessas datas.</p>
          ) : (
            <div className="mt-2 max-h-56 overflow-y-auto rounded-lg border border-slate-200">
              <table className="min-w-full text-xs">
                <tbody>
                  {templates.itens.map((t, i) => (
                    <tr key={t.template_title} onClick={() => alternar(t.template_title)}
                      className={`cursor-pointer ${i % 2 ? 'bg-slate-50' : 'bg-white'} hover:bg-indigo-50`}>
                      <td className="w-8 px-2 py-1.5">
                        <input type="checkbox" checked={marcados.has(t.template_title)} onChange={() => alternar(t.template_title)} onClick={(e) => e.stopPropagation()} />
                      </td>
                      <td className="px-2 py-1.5 font-mono text-slate-700">{t.template_title}</td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-slate-500">{t.entregues.toLocaleString('pt-BR')} entregues</td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-slate-500">{diaBR(t.primeiro_envio)} a {diaBR(t.ultimo_envio)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        {erro && <p className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-700">{erro}</p>}
      </section>

      {resultado && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-base font-semibold text-slate-900">
              {resultado.linhas.length} disparos · {diaBR(resultado.inicio)} a {diaBR(resultado.fim)}
            </h3>
            <button type="button" onClick={() => baixarCsvRelatorioApple(resultado.linhas, resultado.inicio, resultado.fim)}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700">
              Baixar CSV (colunas do template)
            </button>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
            <div className="rounded-xl bg-emerald-50 p-3"><p className="text-xs text-emerald-800">Receita atribuída total</p><p className="text-lg font-semibold text-emerald-800">{brl(totais.apple + totais.outros)}</p><p className="text-[11px] text-emerald-700">mesma conta da aba Resultados NPI</p></div>
            <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Apple Revenue</p><p className="text-lg font-semibold text-emerald-700">{brl(totais.apple)}</p></div>
            <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Revenue não Apple</p><p className="text-lg font-semibold">{brl(totais.outros)}</p><p className="text-[11px] text-slate-400">inclui pedidos sem detalhe de produto</p></div>
            <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Investimento</p><p className="text-lg font-semibold">{brl(totais.invest)}</p></div>
            <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">ROAS</p><p className="text-lg font-semibold">{totais.invest ? ((totais.apple + totais.outros) / totais.invest).toFixed(1).replace('.', ',') : '-'}</p></div>
          </div>
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-left text-slate-500">
                  <th className="px-2 py-1">Canal</th>
                  <th className="px-2 py-1 text-right">Disparos</th>
                  <th className="px-2 py-1 text-right">Envios</th>
                  <th className="px-2 py-1 text-right">Receita (Apple + não Apple)</th>
                  <th className="px-2 py-1 text-right">Investimento</th>
                </tr>
              </thead>
              <tbody>
                {porCanal.map((c) => (
                  <tr key={c.canal} className="border-b border-slate-100">
                    <td className="px-2 py-1 font-medium text-slate-700">{ROTULO_CANAL[c.canal] || c.canal}</td>
                    <td className="px-2 py-1 text-right">{c.disparos.toLocaleString('pt-BR')}</td>
                    <td className="px-2 py-1 text-right">{c.envios.toLocaleString('pt-BR')}</td>
                    <td className="px-2 py-1 text-right">{brl(c.receita)}</td>
                    <td className="px-2 py-1 text-right">{brl(c.invest)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-4 max-h-[32rem] overflow-auto">
            <table className="min-w-full text-xs">
              <thead className="sticky top-0 bg-white">
                <tr className="border-b border-slate-200 text-left text-slate-500">
                  <th className="px-2 py-1">Data</th>
                  <th className="px-2 py-1">Formato</th>
                  <th className="px-2 py-1">Plataforma</th>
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
                    <td className={`px-2 py-1 ${l.plataforma === 'Omni' ? 'font-semibold text-emerald-700' : 'text-slate-600'}`}>{l.plataforma || 'Emarsys'}</td>
                    <td className="px-2 py-1">{l.nome_campanha}</td>
                    <td className="px-2 py-1 text-right">{l.J_envios?.toLocaleString('pt-BR') ?? '-'}</td>
                    <td className="px-2 py-1 text-right">{brl(l.T_receita_apple)}</td>
                    <td className="px-2 py-1 text-right">{brl(l.V_receita_nao_apple)}</td>
                    <td className="px-2 py-1 text-right">{brl(l.AA_investimento)}</td>
                    <td className="px-2 py-1 text-right">{l.Z_roas != null ? l.Z_roas.toFixed(1).replace('.', ',') : '-'}</td>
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
