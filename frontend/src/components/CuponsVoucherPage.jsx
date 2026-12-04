import { useCallback, useEffect, useState } from 'react'
import { extrairDetalheErro, formatarData } from './sacUtils'

const n = (v) => (v == null ? '-' : Number(v).toLocaleString('pt-BR'))

async function chamar(url, opcoes) {
  const res = await fetch(url, opcoes)
  const payload = await res.json().catch(() => null)
  if (!res.ok) throw new Error(extrairDetalheErro(payload) || `Erro ${res.status}`)
  return payload
}

// Cupons do Gerenciamento de voucher omnicanal da Emarsys, copiados para o
// BigQuery para a consulta do SAC (ver backend/services/cupons_voucher.py).
export default function CuponsVoucherPage() {
  const [pools, setPools] = useState(null)
  const [situacao, setSituacao] = useState(null)
  const [ocupado, setOcupado] = useState('')
  const [erro, setErro] = useState('')
  const [aviso, setAviso] = useState('')

  const carregarSituacao = useCallback(async () => {
    try {
      setSituacao(await chamar('/api/cupons-voucher/situacao'))
    } catch (err) {
      setErro(err.message)
    }
  }, [])

  useEffect(() => {
    carregarSituacao()
  }, [carregarSituacao])

  // Enquanto a sincronização roda (ou acabou de ser pedida), atualiza a situação
  // a cada 5 s; quando termina, troca o aviso pelo resultado.
  const [aguardando, setAguardando] = useState(false)
  useEffect(() => {
    if (!situacao?.rodando && !aguardando) return undefined
    const id = setInterval(carregarSituacao, 5000)
    return () => clearInterval(id)
  }, [situacao?.rodando, aguardando, carregarSituacao])

  useEffect(() => {
    if (!aguardando || !situacao || situacao.rodando) return
    const fim = situacao.ultima_execucao?.fim
    if (!fim || fim === aguardando.fimAnterior) return
    setAguardando(false)
    const res = situacao.ultima_execucao
    const comErro = (res.resultado?.conjuntos || []).filter((c) => c.erro).length
    if (res.erro) {
      setAviso('')
      setErro(`Sincronização falhou: ${res.erro}`)
    } else if (comErro) {
      setAviso('')
      setErro(`Sincronização concluída com erro em ${comErro} conjunto(s). Veja a tabela abaixo.`)
    } else {
      setAviso(`Sincronização concluída: ${n(res.resultado?.linhas)} cupom(ns) lidos.`)
    }
  }, [situacao, aguardando])

  const testar = async () => {
    setOcupado('testar')
    setErro('')
    setAviso('')
    try {
      setPools(await chamar('/api/cupons-voucher/pools'))
    } catch (err) {
      setPools(null)
      setErro(err.message)
    } finally {
      setOcupado('')
    }
  }

  const sincronizar = async (completa) => {
    setOcupado(completa ? 'completa' : 'sincronizar')
    setErro('')
    setAviso('')
    try {
      await chamar(`/api/cupons-voucher/sincronizar?completa=${completa}`, { method: 'POST' })
      setAguardando({ fimAnterior: situacao?.ultima_execucao?.fim || null })
      setAviso('Sincronização em andamento. Pode levar alguns minutos; a tabela abaixo se atualiza sozinha.')
      await carregarSituacao()
    } catch (err) {
      setErro(err.message)
    } finally {
      setOcupado('')
    }
  }

  const ultima = situacao?.ultima_execucao
  const botao = 'rounded-lg px-4 py-2 text-sm font-semibold transition disabled:opacity-50'

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
        <h2 className="text-lg font-semibold text-slate-900">Cupons (voucher omnicanal)</h2>
        <p className="mt-1 text-sm text-slate-600">
          Copia os cupons atribuídos nos conjuntos de voucher da Emarsys para o BigQuery, para o SAC consultar pelo CPF.
          {situacao?.agendador_minutos > 0
            ? ` Roda sozinho a cada ${situacao.agendador_minutos} minutos.`
            : ' Agendamento desligado (CUPONS_VOUCHER_SYNC_MINUTOS = 0).'}
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <button type="button" onClick={testar} disabled={!!ocupado}
            className={`${botao} border border-slate-300 text-slate-700 hover:bg-slate-100`}>
            {ocupado === 'testar' ? 'Testando...' : 'Testar acesso a vouchers'}
          </button>
          <button type="button" onClick={() => sincronizar(false)} disabled={!!ocupado || situacao?.rodando}
            className={`${botao} bg-slate-900 text-white hover:bg-slate-700`}>
            {situacao?.rodando ? 'Sincronizando...' : 'Sincronizar agora'}
          </button>
          <button type="button" onClick={() => sincronizar(true)} disabled={!!ocupado || situacao?.rodando}
            className={`${botao} border border-slate-300 text-slate-700 hover:bg-slate-100`}
            title="Exporta os conjuntos inteiros, sem o filtro de data. Use se algum cupom estiver faltando.">
            Sincronização completa
          </button>
        </div>
        {erro && <p className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-700">{erro}</p>}
        {aviso && <p className="mt-4 rounded-lg border border-sky-200 bg-sky-50 px-4 py-2 text-sm text-sky-800">{aviso}</p>}
      </section>

      {pools && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
          <p className="mb-3 text-sm font-semibold text-emerald-700">Acesso ok: {pools.total} conjunto(s) encontrados na Emarsys.</p>
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="py-1">Conjunto</th>
                <th className="py-1 text-right">Atribuídos</th>
                <th className="py-1 text-right">Disponíveis</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pools.itens.map((p) => (
                <tr key={p.id}>
                  <td className="py-1">{p.nome} <span className="text-xs text-slate-400">#{p.id}</span></td>
                  <td className="py-1 text-right">{n(p.atribuidos)}</td>
                  <td className="py-1 text-right">{n(p.disponiveis)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Situação no BigQuery</h3>
          <button type="button" onClick={carregarSituacao} className="text-xs font-semibold text-indigo-600 hover:underline">
            Atualizar
          </button>
        </div>
        {ultima?.erro && (
          <p className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-700">
            Última sincronização falhou: {ultima.erro}
          </p>
        )}
        {situacao?.erro_bq && <p className="mb-3 text-sm text-rose-700">{situacao.erro_bq}</p>}
        {!situacao?.conjuntos?.length ? (
          <p className="text-sm text-slate-500">Nenhuma sincronização registrada ainda.</p>
        ) : (
          <>
            <p className="mb-2 text-sm text-slate-600">{n(situacao.total_cupons)} cupons atribuídos na tabela.</p>
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="py-1">Conjunto</th>
                  <th className="py-1 text-right">Cupons</th>
                  <th className="py-1">Última execução</th>
                  <th className="py-1">Resultado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {situacao.conjuntos.map((c) => (
                  <tr key={c.pool_id} className="align-top">
                    <td className="py-1">{c.nome}</td>
                    <td className="py-1 text-right">{n(c.cupons_na_tabela)}</td>
                    <td className="py-1">{formatarData(c.ultima_execucao)}</td>
                    <td className="py-1">
                      {c.erro
                        ? <span className="text-rose-700">{c.erro}</span>
                        : <span className="text-slate-600">{c.modo}: {n(c.linhas)} linha(s)</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>
    </div>
  )
}
