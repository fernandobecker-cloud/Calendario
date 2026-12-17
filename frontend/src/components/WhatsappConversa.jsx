import { useState } from 'react'
import { extrairDetalheErro } from './sacUtils'

// Consulta de conversa por telefone: o que o cliente mandou, o que respondemos e as campanhas
// de WhatsApp nativo que ele recebeu, no formato de conversa do WhatsApp.

const hora = (s) => (s ? new Date(s).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '')
const dia = (s) => (s ? new Date(s).toLocaleDateString('pt-BR') : '')
const dataHora = (s) => (s ? new Date(s).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '-')

const AVISO = {
  pulado: 'Não respondida',
  erro: 'Erro ao responder',
  descadastrado: 'Descadastrada na Emarsys',
  descadastro_pendente: 'Descadastro pendente',
  descadastro_resolvido: 'Descadastro feito à mão',
}
const STATUS = { READ: '✓✓ lida', DELIVERED: '✓✓ entregue', FAILED: '✕ falhou' }

async function buscar(params) {
  const res = await fetch(`/api/whatsapp-respostas/conversa?${new URLSearchParams(params)}`)
  const p = await res.json().catch(() => null)
  if (!res.ok) throw new Error(extrairDetalheErro(p) || `Erro ${res.status}`)
  return p
}

function Balao({ item }) {
  if (item.tipo === 'aviso') {
    return (
      <div className="my-1 flex justify-center">
        <span className="rounded-md bg-white/80 px-2 py-0.5 text-[11px] text-slate-500 shadow-sm" title={item.detalhe || ''}>
          {AVISO[item.acao] || item.acao}{item.detalhe ? ` · ${item.detalhe}` : ''} · {hora(item.momento)}
        </span>
      </div>
    )
  }
  const nosso = item.tipo !== 'cliente'
  return (
    <div className={`my-1 flex ${nosso ? 'justify-end' : 'justify-start'}`}>
      <div className={`max-w-[75%] rounded-lg px-3 py-1.5 text-sm shadow-sm ${nosso ? 'bg-[#d9fdd3]' : 'bg-white'}`}>
        {item.tipo === 'campanha' && (
          <>
            <p className="text-[11px] font-semibold text-emerald-700">Campanha (Emarsys)</p>
            <p className="text-slate-800">{item.nome}</p>
          </>
        )}
        {item.tipo === 'auto' && (
          <>
            <p className="text-[11px] font-semibold text-emerald-700">
              {item.teste ? 'Envio de teste (portal)' : 'Resposta automática'}
            </p>
            <p className="whitespace-pre-wrap text-slate-800">{item.texto || '(texto não guardado)'}</p>
            {item.aproximado && <p className="mt-0.5 text-[10px] italic text-slate-500">Texto da configuração atual (o enviado não ficou guardado).</p>}
          </>
        )}
        {item.tipo === 'cliente' && (
          <p className="whitespace-pre-wrap text-slate-800">
            {item.texto || <span className="text-xs italic text-slate-400">{item.formato === 'midia' ? '(mídia)' : '(texto já apagado ou vazio)'}</span>}
          </p>
        )}
        <p className="mt-0.5 text-right text-[10px] text-slate-500">
          {hora(item.momento)}{item.tipo === 'campanha' && item.status ? ` · ${STATUS[item.status] || item.status}` : ''}
        </p>
      </div>
    </div>
  )
}

export default function WhatsappConversa() {
  const [final, setFinal] = useState('')
  const [dias, setDias] = useState(30)
  const [carregando, setCarregando] = useState(false)
  const [erro, setErro] = useState('')
  const [dados, setDados] = useState(null)

  const consultar = async (params) => {
    setCarregando(true)
    setErro('')
    try {
      setDados(await buscar({ dias, ...params }))
    } catch (e) {
      setErro(e.message)
      setDados(null)
    } finally {
      setCarregando(false)
    }
  }

  let ultimoDia = ''
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft">
      <h3 className="text-sm font-semibold text-slate-800">Consultar conversa</h3>
      <p className="mt-1 text-xs text-slate-500">
        Pelo final do telefone (4 dígitos ou mais) ou pelo número todo. Mostra o que o cliente mandou, o que respondemos e as
        campanhas de WhatsApp nativo que ele recebeu. O conteúdo das campanhas não vem da Emarsys, só o nome.
      </p>
      <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); consultar({ final }) }}>
        <input value={final} onChange={(e) => setFinal(e.target.value)} inputMode="numeric" placeholder="Ex.: 6141"
          className="w-48 rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        <select value={dias} onChange={(e) => setDias(Number(e.target.value))}
          className="rounded-lg border border-slate-300 px-2 py-2 text-sm text-slate-700">
          <option value={7}>Últimos 7 dias</option>
          <option value={30}>Últimos 30 dias</option>
          <option value={90}>Últimos 90 dias</option>
        </select>
        <button type="submit" disabled={carregando || final.replace(/\D/g, '').length < 4}
          className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
          {carregando ? 'Buscando…' : 'Buscar'}
        </button>
      </form>
      {erro && <p className="mt-2 text-sm text-rose-600">{erro}</p>}

      {dados?.candidatos && (
        <div className="mt-3">
          {!dados.candidatos.length && <p className="text-sm text-slate-500">Nenhuma mensagem de cliente com esse final no período.</p>}
          {dados.candidatos.length > 0 && (
            <>
              <p className="text-xs text-slate-500">
                Mais de um telefone termina assim. Escolha:{dados.mais ? ' (mostrando os 20 mais recentes; digite mais dígitos)' : ''}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {dados.candidatos.map((c) => (
                  <button key={c.chave} type="button" onClick={() => consultar({ chave: c.chave })}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-left text-xs hover:bg-slate-50">
                    <span className="font-medium text-slate-800">{c.telefone}</span>
                    <span className="block text-slate-500">{c.mensagens} msg · última {dataHora(c.ultima)}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {dados?.itens && (
        <div className="mt-3">
          <p className="text-xs text-slate-500">
            <b className="text-slate-700">{dados.telefone}</b> · últimos {dados.dias} dias. Os textos ficam guardados por {dados.dias_texto} dias.
          </p>
          {dados.aviso_campanhas && <p className="mt-1 rounded-lg bg-amber-50 px-3 py-1.5 text-xs text-amber-800">{dados.aviso_campanhas}</p>}
          <div className="mt-2 max-h-[36rem] overflow-y-auto rounded-xl bg-[#efeae2] p-3">
            {!dados.itens.length && <p className="text-center text-xs text-slate-500">Nada nesse período.</p>}
            {dados.itens.map((item, i) => {
              const d = dia(item.momento)
              const separador = d !== ultimoDia
              ultimoDia = d
              return (
                <div key={i}>
                  {separador && (
                    <div className="my-2 flex justify-center">
                      <span className="rounded-md bg-white px-2 py-0.5 text-[11px] text-slate-600 shadow-sm">{d}</span>
                    </div>
                  )}
                  <Balao item={item} />
                </div>
              )
            })}
          </div>
        </div>
      )}
    </section>
  )
}
