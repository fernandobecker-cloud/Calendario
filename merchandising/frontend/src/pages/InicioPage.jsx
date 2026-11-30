import { useEffect, useState } from 'react'
import { api } from '../auth'

export default function InicioPage() {
  const [status, setStatus] = useState(null)
  const [erro, setErro] = useState('')

  useEffect(() => {
    api('/api/status').then(setStatus).catch((e) => setErro(e.message))
  }, [])

  const ok = status?.bigquery === 'ok'
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">Portal Merchandising</h1>
        <p className="mt-1 text-sm text-slate-500">As telas do time de merchandising vão entrar aqui como abas no topo.</p>
      </div>
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Conexão com o BigQuery</p>
        {erro && <p className="mt-2 text-sm text-rose-700">{erro}</p>}
        {!status && !erro && <p className="mt-2 text-sm text-slate-500">Verificando…</p>}
        {status && (
          <p className={`mt-2 text-sm ${ok ? 'text-emerald-700' : 'text-rose-700'}`}>
            {ok ? '✓ Conectado' : `✗ ${status.detalhe}`}
            <span className="ml-2 text-slate-400">
              {status.projeto}.{status.dataset}
            </span>
          </p>
        )}
      </div>
    </div>
  )
}
