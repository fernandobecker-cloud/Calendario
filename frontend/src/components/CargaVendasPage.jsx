import { useCallback, useEffect, useState } from 'react'
import { extrairDetalheErro } from './sacUtils'

// Campos do relatório de vendas, na ordem da extração. [nome, obrigatório]
const COLUNAS = [
  ['Data Completa', true],
  ['Cód Filial', true],
  ['Des Filial', false],
  ['Canal', true],
  ['Negócio', false],
  ['Unidade de Negócio', false],
  ['Status Pedidos', true],
  ['Cód. Produto', false],
  ['Desc. Produto', false],
  ['Número Pedido', true],
  ['Vlr Pedidos Captados', true],
]

const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const n = (v) => Number(v || 0).toLocaleString('pt-BR')
const dia = (iso) => (iso || '').split('-').reverse().join('/')

async function chamar(url, opcoes) {
  const res = await fetch(url, opcoes)
  const payload = await res.json().catch(() => null)
  if (!res.ok) throw new Error(extrairDetalheErro(payload) || `Erro ${res.status}`)
  return payload
}

function Distribuicao({ linhas }) {
  if (!linhas?.length) return null
  return (
    <table className="mt-2 w-full max-w-md text-sm">
      <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
        <tr>
          <th className="py-1">Mês</th>
          <th className="py-1 text-right">Linhas</th>
          <th className="py-1 text-right">Dias</th>
          <th className="py-1 text-right">Último dia</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {linhas.map((m) => (
          <tr key={m.mes}>
            <td className="py-1">{m.mes.split('-').reverse().join('/')}</td>
            <td className="py-1 text-right">{n(m.linhas)}</td>
            <td className="py-1 text-right">{m.dias}</td>
            <td className="py-1 text-right">{dia(m.ultimo_dia)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export default function CargaVendasPage() {
  const [previa, setPrevia] = useState(null)
  const [resultado, setResultado] = useState(null)
  const [distribuicao, setDistribuicao] = useState(null)
  const [ocupado, setOcupado] = useState('')
  const [erro, setErro] = useState('')

  const carregarDistribuicao = useCallback(() => {
    chamar('/api/carga-vendas/distribuicao')
      .then((p) => setDistribuicao(p.por_mes))
      .catch(() => setDistribuicao(null))
  }, [])

  useEffect(carregarDistribuicao, [carregarDistribuicao])

  const escolher = async (evento) => {
    const arquivo = evento.target.files?.[0]
    evento.target.value = ''
    if (!arquivo) return
    setErro('')
    setPrevia(null)
    setResultado(null)
    setOcupado('Lendo o arquivo…')
    try {
      setPrevia(
        await chamar(`/api/carga-vendas/previa?arquivo=${encodeURIComponent(arquivo.name)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: arquivo,
        })
      )
    } catch (e) {
      setErro(e.message)
    } finally {
      setOcupado('')
    }
  }

  const confirmar = async () => {
    setErro('')
    setOcupado('Gravando no BigQuery…')
    try {
      const r = await chamar(`/api/carga-vendas/confirmar?token=${previa.token}`, { method: 'POST' })
      setResultado(r)
      setPrevia(null)
      setDistribuicao(r.por_mes)
    } catch (e) {
      setErro(e.message)
    } finally {
      setOcupado('')
    }
  }

  const descartadas = previa ? previa.descartadas.rodape_ou_vazias + previa.descartadas.data_invalida : 0

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Carga de vendas</h2>
        <p className="mt-1 text-sm text-slate-600">
          Suba o relatório de vendas (.xlsx ou .csv) com a coluna <b>Número Pedido</b>. Só os <b>dias que estão no
          arquivo</b> são substituídos na tabela; os outros dias ficam como estão.
        </p>
        <div className="mt-3 rounded-xl bg-slate-50 px-4 py-3 text-sm">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Campos para selecionar na extração</p>
          <ol className="mt-2 grid list-decimal gap-x-8 gap-y-0.5 pl-5 text-slate-700 sm:grid-cols-2">
            {COLUNAS.map(([nome, obrigatoria]) => (
              <li key={nome}>
                {nome}
                {obrigatoria ? <span className="text-rose-600"> *</span> : null}
              </li>
            ))}
          </ol>
          <p className="mt-2 text-xs text-slate-500">
            <span className="text-rose-600">*</span> obrigatório. A ordem das colunas não importa. Período: os dias que
            quiser atualizar (o mês inteiro também pode).
          </p>
        </div>
        <label className={`mt-4 inline-flex cursor-pointer items-center rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 ${ocupado ? 'pointer-events-none opacity-50' : ''}`}>
          Escolher arquivo
          <input type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={escolher} disabled={!!ocupado} />
        </label>
        {ocupado && <p className="mt-3 text-sm text-slate-500">{ocupado}</p>}
        {erro && <div className="mt-3 rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-700">{erro}</div>}

        {previa && (
          <div className="mt-5 space-y-4">
            <div className="flex flex-wrap gap-3">
              <div className="rounded-xl bg-slate-50 px-4 py-3">
                <p className="text-xs text-slate-500">Arquivo</p>
                <p className="text-sm font-semibold">{previa.arquivo}</p>
              </div>
              <div className="rounded-xl bg-slate-50 px-4 py-3">
                <p className="text-xs text-slate-500">Linhas a gravar</p>
                <p className="text-sm font-semibold">{n(previa.linhas)}</p>
              </div>
              <div className="rounded-xl bg-slate-50 px-4 py-3">
                <p className="text-xs text-slate-500">Vlr Pedidos Captados</p>
                <p className="text-sm font-semibold">{brl(previa.valor)}</p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Dia</th>
                    <th className="px-3 py-2 text-right">Linhas no arquivo</th>
                    <th className="px-3 py-2 text-right">Valor no arquivo</th>
                    <th className="px-3 py-2 text-right">Linhas hoje na tabela</th>
                    <th className="px-3 py-2 text-right">Valor hoje na tabela</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {previa.dias.map((d) => (
                    <tr key={d.dia}>
                      <td className="px-3 py-2 font-medium">{dia(d.dia)}</td>
                      <td className="px-3 py-2 text-right">{n(d.linhas)}</td>
                      <td className="px-3 py-2 text-right">{brl(d.valor)}</td>
                      <td className="px-3 py-2 text-right text-slate-500">{d.linhas_hoje ? n(d.linhas_hoje) : '—'}</td>
                      <td className="px-3 py-2 text-right text-slate-500">{d.linhas_hoje ? brl(d.valor_hoje) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <ul className="space-y-1 text-xs text-slate-600">
              {descartadas > 0 && (
                <li>
                  {n(descartadas)} linha(s) ignoradas: {n(previa.descartadas.rodape_ou_vazias)} de rodapé/vazias
                  (Total, Filtros aplicados)
                  {previa.descartadas.data_invalida > 0 && (
                    <span className="text-amber-700">
                      {' '}e {n(previa.descartadas.data_invalida)} com data inválida (ex.: {previa.exemplos_data_invalida.join(', ')})
                    </span>
                  )}
                  .
                </li>
              )}
              {previa.avisos.sem_numero_pedido > 0 && (
                <li className="text-amber-700">{n(previa.avisos.sem_numero_pedido)} linha(s) sem número do pedido (entram, mas não cruzam com campanhas).</li>
              )}
              {previa.avisos.sem_valor > 0 && <li className="text-amber-700">{n(previa.avisos.sem_valor)} linha(s) sem valor.</li>}
              {previa.colunas_ignoradas.length > 0 && (
                <li>Colunas do arquivo que não existem na tabela (ficam de fora): {previa.colunas_ignoradas.join(', ')}.</li>
              )}
              {previa.colunas_vazias.length > 0 && (
                <li className="text-amber-700">Colunas da tabela que não vieram no arquivo (ficam vazias): {previa.colunas_vazias.join(', ')}.</li>
              )}
            </ul>

            <div className="flex flex-wrap items-center gap-3">
              <button
                onClick={confirmar}
                disabled={!!ocupado}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                Confirmar carga ({previa.dias.length} dia{previa.dias.length > 1 ? 's' : ''})
              </button>
              <button onClick={() => setPrevia(null)} disabled={!!ocupado} className="text-sm text-slate-500 hover:underline">
                Cancelar
              </button>
            </div>
          </div>
        )}

        {resultado && (
          <div className="mt-5 rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            ✓ Carga concluída: {n(resultado.linhas)} linhas em{' '}
            {resultado.dias.map((d) => `${dia(d.dia)} (${n(d.linhas)})`).join(', ')}.
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Tabela de vendas hoje</h2>
        {distribuicao ? <Distribuicao linhas={distribuicao} /> : <p className="mt-2 text-sm text-slate-500">Carregando…</p>}
      </section>
    </div>
  )
}
