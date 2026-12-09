import { useEffect, useState } from 'react'

const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const num = (v) => Number(v || 0).toLocaleString('pt-BR')
const diaBR = (iso) => (iso || '').split('-').reverse().join('/')

function somarDias(iso, dias) {
  const d = new Date(`${iso}T12:00:00`)
  d.setDate(d.getDate() + dias)
  return d.toISOString().slice(0, 10)
}

async function chamar(url, opcoes) {
  const res = await fetch(url, opcoes)
  const payload = await res.json().catch(() => null)
  if (!res.ok) throw new Error(payload?.detail || `Erro ${res.status}`)
  return payload
}

// Resultado da campanha na Emarsys (nome ou ID), do dia do disparo até 7 dias depois.
export function ResultadoEmarsys({ campanha, data }) {
  const [estado, setEstado] = useState({ carregando: true, erro: '', itens: [] })

  useEffect(() => {
    if (!campanha || !data) return
    let vivo = true
    setEstado({ carregando: true, erro: '', itens: [] })
    const params = new URLSearchParams({ nome: campanha.trim(), start: data, end: somarDias(data, 7), exato: 'true' })
    chamar(`/api/open-data/campanha-detalhe?${params}`)
      .then((p) => vivo && setEstado({ carregando: false, erro: '', itens: p.items || [] }))
      .catch((e) => vivo && setEstado({ carregando: false, erro: e.message, itens: [] }))
    return () => { vivo = false }
  }, [campanha, data])

  const { carregando, erro, itens } = estado
  const total = itens.reduce((t, i) => ({
    enviados: t.enviados + i.enviados,
    aberturas: t.aberturas + (i.aberturas || 0),
    pedidos: t.pedidos + i.pedidos_atribuidos,
    receita: t.receita + i.receita_atribuida,
    influenciada: t.influenciada + i.receita_influenciada,
  }), { enviados: 0, aberturas: 0, pedidos: 0, receita: 0, influenciada: 0 })
  const temEmail = itens.some((i) => i.canal === 'email')

  return (
    <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
        Resultado Emarsys · {diaBR(data)} a {diaBR(somarDias(data, 7))}
      </p>
      {carregando ? (
        <p className="mt-2 text-slate-500">Buscando “{campanha}” na Emarsys…</p>
      ) : erro ? (
        <p className="mt-2 text-rose-700">{erro}</p>
      ) : !itens.length ? (
        <p className="mt-2 text-slate-600">Nenhuma campanha da Emarsys com o nome exato ou ID “{campanha}”.</p>
      ) : (
        <>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <div><p className="text-xs text-slate-500">Enviados</p><p className="font-semibold">{num(total.enviados)}</p></div>
            {temEmail && (
              <div>
                <p className="text-xs text-slate-500">Aberturas</p>
                <p className="font-semibold">
                  {num(total.aberturas)}
                  {total.enviados > 0 && <span className="font-normal text-slate-500"> ({((total.aberturas / total.enviados) * 100).toFixed(1)}%)</span>}
                </p>
              </div>
            )}
            <div><p className="text-xs text-slate-500">Pedidos atribuídos</p><p className="font-semibold">{num(total.pedidos)}</p></div>
            <div><p className="text-xs text-slate-500">Receita atribuída</p><p className="font-semibold text-emerald-700">{brl(total.receita)}</p></div>
            <div className="col-span-2"><p className="text-xs text-slate-500">Receita influenciada (valor total dos pedidos)</p><p className="font-semibold">{brl(total.influenciada)}</p></div>
          </div>
          {itens.length > 1 && (
            <details className="mt-3">
              <summary className="cursor-pointer text-xs text-indigo-600">{itens.length} campanhas encontradas</summary>
              <ul className="mt-2 space-y-1 text-xs text-slate-600">
                {itens.map((i) => (
                  <li key={`${i.canal}-${i.campaign_id}`}>
                    <b>{i.nome_campanha}</b> ({i.canal}, ID {i.campaign_id}): {num(i.enviados)} env. · {brl(i.receita_atribuida)}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </div>
  )
}

// Importa a planilha de planejamento (.csv/.xlsx) para o calendário, com prévia.
export function ImportarPlanejamento({ onFechar, onImportado }) {
  const [arquivo, setArquivo] = useState(null)
  const [ano, setAno] = useState('')
  const [previa, setPrevia] = useState(null)
  const [marcados, setMarcados] = useState({})
  const [ocupado, setOcupado] = useState('')
  const [erro, setErro] = useState('')
  const [feito, setFeito] = useState(null)

  const ler = async (f, anoEscolhido) => {
    if (!f) return
    setErro('')
    setPrevia(null)
    setOcupado('Lendo a planilha…')
    try {
      const params = new URLSearchParams({ arquivo: f.name, ...(anoEscolhido ? { ano: anoEscolhido } : {}) })
      const p = await chamar(`/api/events/importar/previa?${params}`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f,
      })
      setPrevia(p)
      setAno(String(p.ano))
      // Por padrão: tudo que ainda não está no calendário e não está cancelado.
      setMarcados(Object.fromEntries(p.eventos.map((e, i) => [i, !e.ja_existe && e.status !== 'Cancelada'])))
    } catch (e) {
      setErro(e.message)
    } finally {
      setOcupado('')
    }
  }

  const importar = async () => {
    const eventos = previa.eventos.filter((_, i) => marcados[i]).map(({ linha, ja_existe, ...e }) => e)
    setErro('')
    setOcupado('Gravando no calendário…')
    try {
      const r = await chamar('/api/events/importar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ eventos }),
      })
      setFeito(r.gravados)
      onImportado?.()
    } catch (e) {
      setErro(e.message)
    } finally {
      setOcupado('')
    }
  }

  const qtd = Object.values(marcados).filter(Boolean).length

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
      <div className="flex max-h-[90vh] w-full max-w-5xl flex-col rounded-2xl bg-white p-6 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-slate-900">Importar planejamento</h2>
          <button type="button" onClick={onFechar} className="rounded-md px-2 py-1 text-slate-500 hover:bg-slate-100">X</button>
        </div>

        {feito != null ? (
          <div>
            <p className="rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-800">✓ {feito} campanha(s) incluída(s) no calendário.</p>
            <button onClick={onFechar} className="mt-4 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white">Fechar</button>
          </div>
        ) : (
          <>
            <p className="text-sm text-slate-600">
              Planilha .csv ou .xlsx com o cabeçalho <b>Data</b> e <b>Canal</b> (as linhas de título acima dele são ignoradas).
              Também lê, se existirem: Horário, Ação/tema ou Campanha, Público, Destino ou Direcionamento, Produto ou Peça/conteúdo,
              Observação, Status e ID Emarsys.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <label className={`inline-flex cursor-pointer items-center rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 ${ocupado ? 'pointer-events-none opacity-50' : ''}`}>
                Escolher arquivo
                <input type="file" accept=".csv,.xlsx,.xls" className="hidden"
                  onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; setArquivo(f); ler(f, '') }} />
              </label>
              {arquivo && <span className="text-sm text-slate-600">{arquivo.name}</span>}
              {previa && (
                <label className="flex items-center gap-2 text-sm text-slate-600">
                  Ano das datas sem ano
                  <input value={ano} onChange={(e) => setAno(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    className="w-20 rounded-lg border border-slate-300 px-2 py-1" />
                  <button onClick={() => ler(arquivo, ano)} disabled={ano.length !== 4 || !!ocupado}
                    className="text-indigo-600 hover:underline disabled:opacity-40">aplicar</button>
                </label>
              )}
            </div>
            {ocupado && <p className="mt-3 text-sm text-slate-500">{ocupado}</p>}
            {erro && <div className="mt-3 rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-700">{erro}</div>}

            {previa && (
              <>
                <p className="mt-4 text-xs text-slate-500">
                  {previa.eventos.length} linha(s) lidas{previa.ignoradas ? `, ${previa.ignoradas} ignorada(s) (total/sem data)` : ''}.
                  Já desmarcadas: as que já estão no calendário (mesma data, canal e campanha) e as canceladas.
                </p>
                <div className="mt-2 min-h-0 flex-1 overflow-auto rounded-lg border border-slate-200">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-slate-50 text-left uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="px-2 py-2">
                          <input type="checkbox" checked={qtd === previa.eventos.length && qtd > 0}
                            onChange={(e) => setMarcados(Object.fromEntries(previa.eventos.map((_, i) => [i, e.target.checked])))} />
                        </th>
                        <th className="px-2 py-2">Data</th>
                        <th className="px-2 py-2">Hora</th>
                        <th className="px-2 py-2">Canal</th>
                        <th className="px-2 py-2">Campanha</th>
                        <th className="px-2 py-2">Direcionamento</th>
                        <th className="px-2 py-2">Público</th>
                        <th className="px-2 py-2">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {previa.eventos.map((e, i) => (
                        <tr key={i} className={marcados[i] ? '' : 'text-slate-400'}>
                          <td className="px-2 py-1.5">
                            <input type="checkbox" checked={!!marcados[i]} onChange={(ev) => setMarcados((m) => ({ ...m, [i]: ev.target.checked }))} />
                          </td>
                          <td className="whitespace-nowrap px-2 py-1.5">{diaBR(e.data)}</td>
                          <td className="px-2 py-1.5">{e.horario}</td>
                          <td className="px-2 py-1.5">{e.canal}</td>
                          <td className="px-2 py-1.5">
                            {e.campanha}
                            {e.ja_existe && <span className="ml-1 rounded bg-amber-100 px-1 text-amber-800">já no calendário</span>}
                          </td>
                          <td className="px-2 py-1.5">{e.direcionamento}</td>
                          <td className="max-w-[220px] truncate px-2 py-1.5" title={e.publico}>{e.publico}</td>
                          <td className="px-2 py-1.5">{e.status}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="mt-4 flex justify-end gap-2">
                  <button onClick={onFechar} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50">Cancelar</button>
                  <button onClick={importar} disabled={!qtd || !!ocupado}
                    className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
                    Importar {qtd} campanha(s)
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}
