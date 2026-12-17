import { useEffect, useState } from 'react'
import { extrairDetalheErro } from './sacUtils'
import { AcoesRespostaAutomatica, ConfigRespostaAutomatica } from './WhatsappAutoConfig'
import WhatsappConversa from './WhatsappConversa'

// Respostas dos clientes às campanhas de WhatsApp nativo (número da Sinch), na aba Adm.
// O portal grava o que chega pelo webhook da Sinch e, se ligado, responde na hora (ver WhatsappAutoConfig).

const ROTULO = {
  descadastro: 'Pediu para sair',
  atendimento: 'Pediu atendimento',
  interesse: 'Interesse / dúvida de compra',
  botao: 'Botão de resposta',
  midia: 'Foto, áudio ou arquivo',
  outro: 'Outros',
}
const COR = {
  descadastro: 'bg-rose-100 text-rose-700',
  atendimento: 'bg-amber-100 text-amber-800',
  interesse: 'bg-emerald-100 text-emerald-700',
  botao: 'bg-sky-100 text-sky-700',
  midia: 'bg-violet-100 text-violet-700',
  outro: 'bg-slate-100 text-slate-600',
}
const CATEGORIAS = Object.keys(ROTULO)

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const diaBR = (s) => (s || '').slice(0, 10).split('-').reverse().join('/')
const SELO_ACAO = {
  respondido: ['Respondida', 'bg-emerald-50 text-emerald-700'],
  descadastrado: ['Descadastrada', 'bg-emerald-50 text-emerald-700'],
  descadastro_pendente: ['Descadastro pendente', 'bg-amber-50 text-amber-700'],
  erro: ['Erro no envio', 'bg-rose-50 text-rose-700'],
  pulado: ['Não respondida', 'bg-slate-100 text-slate-600'],
}

function SeloAcao({ item }) {
  if (!item.acao) return <span className="text-xs text-slate-400">-</span>
  const [rotulo, cor] = SELO_ACAO[item.acao] || [item.acao, 'bg-slate-100 text-slate-600']
  return (
    <div title={item.acao_detalhe || ''}>
      <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${cor}`}>{rotulo}</span>
      <p className="mt-0.5 whitespace-nowrap text-[11px] text-slate-500">
        {item.acao === 'pulado' || item.acao === 'erro' ? (item.acao_detalhe || '') : horaBR(item.acao_em)}
      </p>
    </div>
  )
}

const horaBR = (s) => (s ? new Date(s).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '-')
const pct = (v) => (v == null ? '-' : `${(v * 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`)
const num = (v) => Number(v || 0).toLocaleString('pt-BR')

function Selo({ categoria }) {
  return <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-medium ${COR[categoria] || COR.outro}`}>{ROTULO[categoria] || categoria}</span>
}

export default function WhatsappRespostasPage() {
  const hoje = new Date()
  const [inicio, setInicio] = useState(iso(new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() - 29)))
  const [fim, setFim] = useState(iso(hoje))
  const [dados, setDados] = useState(null)
  const [carregando, setCarregando] = useState(false)
  const [erro, setErro] = useState('')
  const [filtro, setFiltro] = useState('')
  const [versao, setVersao] = useState(0)

  const carregar = async () => {
    setCarregando(true)
    setErro('')
    try {
      const res = await fetch(`/api/whatsapp-respostas/resumo?${new URLSearchParams({ inicio, fim })}`)
      const p = await res.json().catch(() => null)
      if (!res.ok) throw new Error(extrairDetalheErro(p) || `Erro ${res.status}`)
      setDados(p)
      setVersao((v) => v + 1)
    } catch (e) {
      setErro(e.message)
    } finally {
      setCarregando(false)
    }
  }

  useEffect(() => { carregar() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const maxDia = Math.max(1, ...(dados?.por_dia || []).map((d) => d.respostas))
  const ultimas = (dados?.ultimas || []).filter((u) => !filtro || u.categoria === filtro)

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
        <h2 className="text-lg font-semibold text-slate-900">Respostas de WhatsApp</h2>
        <p className="mt-1 text-sm text-slate-600">
          O que os clientes respondem às campanhas de WhatsApp nativo da Emarsys (número da Sinch). Esse dado não vem no
          Open Data: chega pelo webhook da Sinch. A resposta automática é configurada no fim da página.
        </p>

        {dados && (
          <div className={`mt-3 rounded-lg px-3 py-2 text-xs ${dados.configurado ? (dados.ultima_recebida ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-800') : 'bg-rose-50 text-rose-700'}`}>
            {!dados.configurado
              ? 'Webhook ainda não configurado: falta a variável SINCH_WEBHOOK_SECRET no Render.'
              : dados.ultima_recebida
                ? `Recebendo. Última resposta: ${horaBR(dados.ultima_recebida)} · ${num(dados.ultimas_24h)} nas últimas 24 h.`
                : 'Configurado, mas nenhuma resposta chegou ainda. Confira se o webhook foi cadastrado na Sinch (gatilho MESSAGE_INBOUND).'}
          </div>
        )}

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
          <button type="button" onClick={carregar} disabled={carregando || inicio > fim}
            className="rounded-lg bg-slate-900 px-5 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50">
            {carregando ? 'Carregando…' : 'Atualizar'}
          </button>
        </div>
        <p className="mt-2 text-xs text-slate-500">Até 93 dias. O texto das mensagens fica guardado por {dados?.dias_texto || 30} dias; depois só a categoria.</p>
        {erro && <p className="mt-3 text-sm text-rose-600">{erro}</p>}
      </section>

      {dados && (
        <>
          <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ['Respostas', num(dados.total_respostas)],
              ['Pessoas que responderam', num(dados.pessoas)],
              ['Pediram para sair', num((dados.por_categoria.find((c) => c.categoria === 'descadastro') || {}).pessoas)],
              ['Ligadas a um contato da Emarsys', dados.pessoas ? pct(dados.pessoas_identificadas / dados.pessoas) : '-'],
            ].map(([rotulo, valor]) => (
              <div key={rotulo} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-soft">
                <p className="text-xs text-slate-500">{rotulo}</p>
                <p className="mt-1 text-2xl font-semibold text-slate-900">{valor}</p>
              </div>
            ))}
          </section>

          <AcoesRespostaAutomatica inicio={dados.inicio} fim={dados.fim} versao={versao} />

          <section className="grid gap-5 lg:grid-cols-2">
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft">
              <h3 className="text-sm font-semibold text-slate-800">Por categoria</h3>
              <p className="mt-1 text-xs text-slate-500">Classificação automática pelo texto (palavras como “sair”, “atendente”, “preço”).</p>
              <table className="mt-3 min-w-full text-sm">
                <thead><tr className="text-left text-xs text-slate-500"><th className="py-1">Categoria</th><th className="py-1 text-right">Respostas</th><th className="py-1 text-right">Pessoas</th></tr></thead>
                <tbody>
                  {dados.por_categoria.map((c) => (
                    <tr key={c.categoria} className="border-t border-slate-100">
                      <td className="py-1.5"><Selo categoria={c.categoria} /></td>
                      <td className="py-1.5 text-right">{num(c.respostas)}</td>
                      <td className="py-1.5 text-right">{num(c.pessoas)}</td>
                    </tr>
                  ))}
                  {!dados.por_categoria.length && <tr><td colSpan={3} className="py-3 text-xs text-slate-400">Nenhuma resposta no período.</td></tr>}
                </tbody>
              </table>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft">
              <h3 className="text-sm font-semibold text-slate-800">Por dia</h3>
              <div className="mt-3 space-y-1">
                {dados.por_dia.map((d) => (
                  <div key={d.dia} className="flex items-center gap-2 text-xs">
                    <span className="w-12 shrink-0 text-slate-500">{diaBR(d.dia).slice(0, 5)}</span>
                    <div className="h-3 flex-1 rounded bg-slate-100">
                      <div className="h-3 rounded bg-emerald-500" style={{ width: `${(d.respostas / maxDia) * 100}%` }} />
                    </div>
                    <span className="w-24 shrink-0 text-right text-slate-700">{num(d.respostas)} · {num(d.pessoas)} pess.</span>
                  </div>
                ))}
                {!dados.por_dia.length && <p className="text-xs text-slate-400">Nenhuma resposta no período.</p>}
              </div>
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft">
            <h3 className="text-sm font-semibold text-slate-800">Por campanha</h3>
            <p className="mt-1 text-xs text-slate-500">
              Campanha = última campanha de WhatsApp nativo que a pessoa recebeu até {dados.janela_dias} dias antes de responder.
              Taxa = pessoas que responderam ÷ contatos que receberam.
              {dados.sem_campanha.respostas > 0 && ` ${num(dados.sem_campanha.respostas)} resposta(s) de ${num(dados.sem_campanha.pessoas)} pessoa(s) sem campanha identificada (telefone sem contato na ponte ou sem envio recente).`}
            </p>
            <div className="mt-3 overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-slate-500">
                    <th className="py-1 pr-3">Campanha</th><th className="py-1 pr-3">1º envio</th><th className="py-1 pr-3 text-right">Receberam</th>
                    <th className="py-1 pr-3 text-right">Responderam</th><th className="py-1 pr-3 text-right">Taxa</th>
                    <th className="py-1 pr-3 text-right">Sair</th><th className="py-1 pr-3 text-right">Atendimento</th><th className="py-1 text-right">Interesse</th>
                  </tr>
                </thead>
                <tbody>
                  {dados.por_campanha.map((c) => (
                    <tr key={c.campanha} className="border-t border-slate-100">
                      <td className="py-1.5 pr-3 text-slate-800">{c.campanha}</td>
                      <td className="py-1.5 pr-3 text-slate-500">{diaBR(c.primeiro_envio) || '-'}</td>
                      <td className="py-1.5 pr-3 text-right">{c.enviados ? num(c.enviados) : '-'}</td>
                      <td className="py-1.5 pr-3 text-right">{num(c.responderam)}</td>
                      <td className="py-1.5 pr-3 text-right font-medium">{pct(c.taxa)}</td>
                      <td className="py-1.5 pr-3 text-right text-rose-700">{num(c.pessoas_descadastro)}</td>
                      <td className="py-1.5 pr-3 text-right text-amber-800">{num(c.pessoas_atendimento)}</td>
                      <td className="py-1.5 text-right text-emerald-700">{num(c.pessoas_interesse)}</td>
                    </tr>
                  ))}
                  {!dados.por_campanha.length && <tr><td colSpan={8} className="py-3 text-xs text-slate-400">Nenhuma resposta ligada a campanha no período.</td></tr>}
                </tbody>
              </table>
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-800">Últimas respostas</h3>
              <select value={filtro} onChange={(e) => setFiltro(e.target.value)}
                className="rounded-lg border border-slate-300 px-2 py-1 text-xs text-slate-700">
                <option value="">Todas as categorias</option>
                {CATEGORIAS.map((c) => <option key={c} value={c}>{ROTULO[c]}</option>)}
              </select>
            </div>
            <p className="mt-1 text-xs text-slate-500">As 100 mais recentes do período, com o telefone mascarado.</p>
            <div className="mt-3 max-h-[28rem] overflow-y-auto">
              <table className="min-w-full text-sm">
                <thead className="sticky top-0 bg-white">
                  <tr className="text-left text-xs text-slate-500">
                    <th className="py-1 pr-3">Quando</th><th className="py-1 pr-3">Telefone</th><th className="py-1 pr-3">Categoria</th>
                    <th className="py-1 pr-3">Mensagem</th><th className="py-1 pr-3">Resposta automática</th><th className="py-1">Campanha</th>
                  </tr>
                </thead>
                <tbody>
                  {ultimas.map((u, i) => (
                    <tr key={i} className="border-t border-slate-100 align-top">
                      <td className="whitespace-nowrap py-1.5 pr-3 text-xs text-slate-500">{horaBR(u.recebido_em)}</td>
                      <td className="whitespace-nowrap py-1.5 pr-3 text-xs text-slate-500">{u.telefone}</td>
                      <td className="py-1.5 pr-3"><Selo categoria={u.categoria} /></td>
                      <td className="py-1.5 pr-3 text-slate-800">{u.texto || <span className="text-xs text-slate-400">{u.tipo === 'midia' ? '(mídia)' : '(texto já apagado ou vazio)'}</span>}</td>
                      <td className="py-1.5 pr-3"><SeloAcao item={u} /></td>
                      <td className="py-1.5 text-xs text-slate-600">{u.campanha || '-'}</td>
                    </tr>
                  ))}
                  {!ultimas.length && <tr><td colSpan={6} className="py-3 text-xs text-slate-400">Nada por aqui.</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      <WhatsappConversa />

      <ConfigRespostaAutomatica />
    </div>
  )
}
