import { useEffect, useState } from 'react'
import { extrairDetalheErro } from './sacUtils'

// Fase 2 das respostas de WhatsApp: configuração da resposta automática e acompanhamento.

const GRUPOS = [
  ['atendimento', 'Pediu atendimento', 'Pedido, entrega, troca, cancelamento, buyback…'],
  ['interesse', 'Interesse / dúvida de compra', 'Preço, link, “quero”, cupom, loja…'],
  ['descadastro', 'Pediu para sair', 'Só quando a mensagem é claramente um pedido para sair.'],
  ['outro', 'Outros (inclui botões e mídia)', 'Qualquer outra mensagem.'],
]
const ROTULO_ACAO = {
  respondido: 'Respondidas', pulado: 'Não respondidas', descadastrado: 'Descadastradas na Emarsys',
  descadastro_pendente: 'Descadastro pendente', erro: 'Erros',
}
const ROTULO_ACAO_CURTO = { ...ROTULO_ACAO, respondido: 'Respondida', pulado: 'Não respondida', erro: 'Erro', teste: 'Envio de teste', descadastro_resolvido: 'Descadastro feito à mão' }
const horaBR = (s) => (s ? new Date(s).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '-')
const telBR = (t) => (t && t.length === 11 ? `(${t.slice(0, 2)}) ${t.slice(2, 7)}-${t.slice(7)}` : t)

async function chamar(url, opcoes) {
  const res = await fetch(url, opcoes)
  const p = await res.json().catch(() => null)
  if (!res.ok) throw new Error(extrairDetalheErro(p) || `Erro ${res.status}`)
  return p
}

function Chave({ ligado, onChange, rotulo }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-700">
      <button type="button" role="switch" aria-checked={ligado} onClick={() => onChange(!ligado)}
        className={`relative h-5 w-9 rounded-full transition ${ligado ? 'bg-emerald-500' : 'bg-slate-300'}`}>
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition ${ligado ? 'left-4' : 'left-0.5'}`} />
      </button>
      {rotulo}
    </label>
  )
}

export function ConfigRespostaAutomatica() {
  const [cfg, setCfg] = useState(null)
  const [testeTexto, setTesteTexto] = useState('')
  const [erro, setErro] = useState('')
  const [salvando, setSalvando] = useState(false)
  const [salvo, setSalvo] = useState('')
  const [teste, setTeste] = useState({ numero: '', enviando: false, ok: '', erro: '' })
  const [aberto, setAberto] = useState(false)
  const [sujo, setSujo] = useState(false)

  const enviarTeste = async () => {
    const numero = teste.numero || (cfg.numeros_teste || [])[0] || ''
    setTeste({ ...teste, numero, enviando: true, ok: '', erro: '' })
    try {
      const p = await chamar('/api/whatsapp-respostas/teste-envio', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ telefone: numero }),
      })
      setTeste({ numero, enviando: false, erro: '', ok: `A Sinch aceitou (id ${p.sinch_message_id}). Se não chegar em 1 minuto, procure esse id no log de mensagens da Sinch.` })
    } catch (e) {
      setTeste({ numero, enviando: false, ok: '', erro: e.message })
    }
  }

  const aplicar = (p) => {
    setCfg(p)
    setTesteTexto((p.numeros_teste || []).join('\n'))
    setSujo(false)
  }
  useEffect(() => { chamar('/api/whatsapp-respostas/config').then(aplicar).catch((e) => setErro(e.message)) }, [])

  if (!cfg) return erro ? <p className="text-sm text-rose-600">{erro}</p> : <p className="text-sm text-slate-400">Carregando configuração…</p>

  const muda = (campo, valor) => { setCfg({ ...cfg, [campo]: valor }); setSalvo(''); setSujo(true) }
  const mudaResp = (grupo, campo, valor) => {
    setCfg({ ...cfg, respostas: { ...cfg.respostas, [grupo]: { ...cfg.respostas[grupo], [campo]: valor } } })
    setSalvo('')
    setSujo(true)
  }
  const previa = (texto) => (texto || '')
    .replaceAll('{link_atendimento}', cfg.link_atendimento || '⚠ link de atendimento vazio')
    .replaceAll('{link_site}', cfg.link_site || '⚠ link do site vazio')
  const numeros = testeTexto.split(/[\n,;]+/).map((n) => n.trim()).filter(Boolean)

  const salvar = async () => {
    setSalvando(true)
    setErro('')
    try {
      const { padrao, credenciais_ok, atualizado_em, atualizado_por, ...corpo } = cfg // eslint-disable-line no-unused-vars
      const p = await chamar('/api/whatsapp-respostas/config', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...corpo, numeros_teste: numeros }),
      })
      aplicar(p)
      setSalvo('Salvo.')
    } catch (e) {
      setErro(e.message)
    } finally {
      setSalvando(false)
    }
  }

  const modo = !cfg.ativo ? ['Desligada: ninguém recebe resposta automática.', 'bg-slate-100 text-slate-700']
    : numeros.length ? [`Modo teste: só ${numeros.length} número(s) da lista recebem resposta.`, 'bg-amber-50 text-amber-800']
      : ['Ligada para todos os clientes.', 'bg-emerald-50 text-emerald-800']

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-slate-900">Resposta automática</h3>
          <p className="mt-1 text-sm text-slate-600">
            Responde na hora, pela Sinch, quem escreve para o número das campanhas. No máximo uma resposta por pessoa a cada
            intervalo, o que também evita conversa em loop com robôs de outras empresas.
          </p>
        </div>
        <button type="button" onClick={() => setAberto(!aberto)}
          className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50">
          {aberto ? 'Fechar configuração' : 'Abrir configuração'}
        </button>
      </div>
      <p className={`mt-3 rounded-lg px-3 py-2 text-xs ${modo[1]}`}>
        {modo[0]}
        {!aberto && sujo && <span className="ml-1 font-semibold text-rose-700">Há alterações não salvas: abra e salve, ou recarregue a página para descartar.</span>}
        {!aberto && cfg.atualizado_em && <span className="ml-1 opacity-75">Última alteração: {horaBR(cfg.atualizado_em)}{cfg.atualizado_por ? ` por ${cfg.atualizado_por}` : ''}.</span>}
      </p>
      {aberto && (<>
      <div className="mt-3">
        <Chave ligado={cfg.ativo} onChange={(v) => muda('ativo', v)} rotulo={<b>{cfg.ativo ? 'Ligada' : 'Desligada'}</b>} />
      </div>
      {!cfg.credenciais_ok && (
        <p className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">
          Faltam as variáveis SINCH_PROJECT_ID, SINCH_KEY_ID e SINCH_KEY_SECRET no Render: sem elas nada é enviado.
        </p>
      )}

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm text-slate-600">
          Números de teste <span className="text-xs text-slate-400">Um por linha. Preenchido = só eles recebem. Vazio = todos.</span>
          <textarea rows={3} value={testeTexto} onChange={(e) => { setTesteTexto(e.target.value); setSalvo(''); setSujo(true) }}
            placeholder="11 98765-4321" className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900" />
        </label>
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm text-slate-600">
            Link do atendimento <span className="text-xs text-slate-400">Entra no lugar de {'{link_atendimento}'}</span>
            <input value={cfg.link_atendimento} onChange={(e) => muda('link_atendimento', e.target.value)} placeholder="https://wa.me/55…"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900" />
          </label>
          <label className="flex flex-col gap-1 text-sm text-slate-600">
            Link do site <span className="text-xs text-slate-400">Entra no lugar de {'{link_site}'}</span>
            <input value={cfg.link_site} onChange={(e) => muda('link_site', e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900" />
          </label>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-6">
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Intervalo entre respostas para a mesma pessoa
          <input type="number" min={1} max={720} value={cfg.intervalo_horas} onChange={(e) => muda('intervalo_horas', e.target.value)}
            className="w-20 rounded-lg border border-slate-300 px-2 py-1 text-sm text-slate-900" /> horas
        </label>
        <Chave ligado={cfg.descadastrar_emarsys} onChange={(v) => muda('descadastrar_emarsys', v)}
          rotulo={<span>Descadastrar na Emarsys automaticamente <span className="text-xs text-amber-700">(experimental)</span></span>} />
      </div>
      <p className="mt-1 text-xs text-slate-500">
        Com o descadastro automático desligado, ou se a Emarsys não achar o contato pelo celular, o pedido vai para a lista de
        descadastros pendentes abaixo, para fazer à mão.
      </p>

      <div className="mt-5 space-y-4">
        {GRUPOS.map(([g, titulo, ajuda]) => {
          const r = cfg.respostas[g] || {}
          return (
            <div key={g} className="rounded-xl border border-slate-200 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-slate-800">{titulo}</p>
                  <p className="text-xs text-slate-500">{ajuda}</p>
                </div>
                <div className="flex items-center gap-3">
                  <button type="button" onClick={() => mudaResp(g, 'texto', cfg.padrao.respostas[g].texto)}
                    className="text-xs text-slate-500 underline hover:text-slate-800">Texto padrão</button>
                  <Chave ligado={!!r.ativo} onChange={(v) => mudaResp(g, 'ativo', v)} rotulo={r.ativo ? 'Responde' : 'Não responde'} />
                </div>
              </div>
              <textarea rows={3} value={r.texto || ''} onChange={(e) => mudaResp(g, 'texto', e.target.value)} disabled={!r.ativo}
                className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50 disabled:text-slate-400" />
              {r.ativo && <p className="mt-1 whitespace-pre-wrap rounded-lg bg-emerald-50/60 px-3 py-2 text-xs text-slate-700"><b>Cliente recebe:</b> {previa(r.texto)}</p>}
            </div>
          )
        })}
      </div>

      <div className="mt-5 rounded-xl border border-dashed border-slate-300 p-4">
        <p className="text-sm font-semibold text-slate-800">Envio de teste</p>
        <p className="text-xs text-slate-500">
          Manda um texto de teste agora e mostra a resposta da Sinch. O número precisa ter escrito para o número das campanhas
          nas últimas 24 h (regra do WhatsApp para texto livre).
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input value={teste.numero} onChange={(e) => setTeste({ ...teste, numero: e.target.value })}
            placeholder={(cfg.numeros_teste || [])[0] || '11 98765-4321'}
            className="w-48 rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900" />
          <button type="button" onClick={enviarTeste} disabled={teste.enviando}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            {teste.enviando ? 'Enviando…' : 'Enviar teste'}
          </button>
        </div>
        {teste.ok && <p className="mt-2 text-xs text-emerald-700">{teste.ok}</p>}
        {teste.erro && <p className="mt-2 break-words text-xs text-rose-600">{teste.erro}</p>}
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button type="button" onClick={salvar} disabled={salvando}
          className="rounded-lg bg-slate-900 px-5 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50">
          {salvando ? 'Salvando…' : 'Salvar configuração'}
        </button>
        {salvo && <span className="text-sm text-emerald-700">{salvo}</span>}
        {erro && <span className="text-sm text-rose-600">{erro}</span>}
        {cfg.atualizado_em && <span className="text-xs text-slate-400">Última alteração: {horaBR(cfg.atualizado_em)} por {cfg.atualizado_por}</span>}
      </div>
      </>)}
    </section>
  )
}

export function AcoesRespostaAutomatica({ inicio, fim, versao }) {
  const [dados, setDados] = useState(null)
  const [erro, setErro] = useState('')
  const [marcando, setMarcando] = useState('')

  const [locais, setLocais] = useState([])
  const carregar = () => {
    chamar('/api/whatsapp-respostas/ultimas-acoes').then((p) => setLocais(p.itens || [])).catch(() => {})
    return chamar(`/api/whatsapp-respostas/acoes?${new URLSearchParams({ inicio, fim })}`)
      .then((p) => { setDados(p); setErro('') }).catch((e) => setErro(e.message))
  }
  useEffect(() => { carregar() }, [versao]) // eslint-disable-line react-hooks/exhaustive-deps

  const resolver = async (telefone) => {
    setMarcando(telefone)
    try {
      await chamar('/api/whatsapp-respostas/descadastro-resolvido', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ telefone }),
      })
      setDados((d) => ({ ...d, descadastros_pendentes: d.descadastros_pendentes.filter((p) => p.telefone !== telefone) }))
    } catch (e) {
      setErro(e.message)
    } finally {
      setMarcando('')
    }
  }

  if (erro) return <p className="text-sm text-rose-600">{erro}</p>
  if (!dados) return null
  const porAcao = dados.contagem.reduce((acc, c) => ({ ...acc, [c.acao]: (acc[c.acao] || 0) + c.n }), {})
  const pulos = dados.contagem.filter((c) => c.acao === 'pulado')

  return (
    <section className="grid gap-5 lg:grid-cols-2">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft">
        <h3 className="text-sm font-semibold text-slate-800">O que a resposta automática fez no período</h3>
        <div className="mt-3 grid grid-cols-2 gap-2">
          {Object.keys(ROTULO_ACAO).map((a) => (
            <div key={a} className="rounded-lg bg-slate-50 px-3 py-2">
              <p className="text-[11px] text-slate-500">{ROTULO_ACAO[a]}</p>
              <p className={`text-lg font-semibold ${a === 'erro' && porAcao[a] ? 'text-rose-600' : 'text-slate-900'}`}>{(porAcao[a] || 0).toLocaleString('pt-BR')}</p>
            </div>
          ))}
        </div>
        {pulos.length > 0 && (
          <ul className="mt-3 space-y-0.5 text-xs text-slate-500">
            {pulos.map((p) => <li key={p.detalhe}>Não respondidas — {p.detalhe}: {p.n}</li>)}
          </ul>
        )}
        {locais.length > 0 && (
          <div className="mt-4">
            <p className="text-xs font-semibold text-slate-700">Últimas ações (registro do portal, na hora)</p>
            <div className="mt-1 max-h-56 overflow-y-auto">
              <table className="min-w-full text-xs">
                <tbody>
                  {locais.map((a, i) => (
                    <tr key={i} className="border-t border-slate-100 align-top">
                      <td className="whitespace-nowrap py-1 pr-2 text-slate-500">{horaBR(a.momento)}</td>
                      <td className="whitespace-nowrap py-1 pr-2 text-slate-500">{a.telefone}</td>
                      <td className={`whitespace-nowrap py-1 pr-2 font-medium ${a.acao === 'erro' ? 'text-rose-600' : 'text-slate-800'}`}>{ROTULO_ACAO_CURTO[a.acao] || a.acao}</td>
                      <td className="break-words py-1 text-slate-600">{a.detalhe}{a.sinch_id ? ` · id Sinch ${a.sinch_id}` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {dados.erros_recentes.length > 0 && (
          <div className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">
            <p className="font-semibold">Erros recentes</p>
            {dados.erros_recentes.map((e, i) => <p key={i} className="mt-1 break-words">{horaBR(e.momento)} · {e.detalhe}</p>)}
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft">
        <h3 className="text-sm font-semibold text-slate-800">Descadastros pendentes ({dados.descadastros_pendentes.length})</h3>
        <p className="mt-1 text-xs text-slate-500">
          Pediram para sair e ainda não foram descadastrados na Emarsys. Tire o opt-in de WhatsApp do contato e marque como feito.
        </p>
        <div className="mt-3 max-h-72 overflow-y-auto">
          <table className="min-w-full text-sm">
            <tbody>
              {dados.descadastros_pendentes.map((p) => (
                <tr key={p.telefone} className="border-t border-slate-100 align-top">
                  <td className="whitespace-nowrap py-1.5 pr-3 font-mono text-xs text-slate-800">{telBR(p.telefone)}</td>
                  <td className="py-1.5 pr-3 text-xs text-slate-500">{horaBR(p.momento)}<br />{p.detalhe}</td>
                  <td className="py-1.5 text-right">
                    <button type="button" onClick={() => resolver(p.telefone)} disabled={marcando === p.telefone}
                      className="rounded-lg border border-slate-300 px-2 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                      {marcando === p.telefone ? '…' : 'Feito'}
                    </button>
                  </td>
                </tr>
              ))}
              {!dados.descadastros_pendentes.length && <tr><td className="py-3 text-xs text-slate-400">Nenhum pendente.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  )
}
