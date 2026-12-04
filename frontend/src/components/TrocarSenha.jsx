import { useState } from 'react'

// Formulário de troca de senha. "obrigatoria" = primeiro acesso / senha provisória.
export default function TrocarSenha({ obrigatoria = false, nome, onConcluido, onCancelar, onSair }) {
  const [atual, setAtual] = useState('')
  const [nova, setNova] = useState('')
  const [confirma, setConfirma] = useState('')
  const [erro, setErro] = useState('')
  const [salvando, setSalvando] = useState(false)

  const enviar = async (e) => {
    e.preventDefault()
    setErro('')
    if (nova !== confirma) {
      setErro('A confirmação não é igual à nova senha.')
      return
    }
    setSalvando(true)
    try {
      const res = await fetch('/api/me/password', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ current_password: atual, new_password: nova }),
      })
      const payload = await res.json().catch(() => null)
      if (!res.ok) {
        setErro(typeof payload?.detail === 'string' ? payload.detail : 'Não foi possível trocar a senha.')
        return
      }
      onConcluido()
    } catch {
      setErro('Erro ao conectar ao servidor.')
    } finally {
      setSalvando(false)
    }
  }

  const campo = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-200'

  return (
    <form onSubmit={enviar} className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">{obrigatoria ? `Olá${nome ? `, ${nome.split(' ')[0]}` : ''}! Crie sua senha` : 'Trocar senha'}</h2>
        <p className="mt-1 text-sm text-slate-500">
          {obrigatoria
            ? 'Você entrou com uma senha provisória. Crie a sua senha para continuar.'
            : 'Depois de trocar, os outros aparelhos onde você estiver logado são desconectados.'}
        </p>
      </div>
      {erro && <p className="rounded-lg bg-rose-50 px-4 py-2 text-sm text-rose-700">{erro}</p>}
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="font-medium text-slate-700">{obrigatoria ? 'Senha provisória' : 'Senha atual'}</span>
        <input type="password" required autoComplete="current-password" value={atual}
          onChange={(e) => setAtual(e.target.value)} className={campo} />
      </label>
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="font-medium text-slate-700">Nova senha</span>
        <input type="password" required autoComplete="new-password" value={nova}
          onChange={(e) => setNova(e.target.value)} className={campo} />
        <span className="text-xs text-slate-400">Mínimo de 8 caracteres, com letras e números.</span>
      </label>
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="font-medium text-slate-700">Confirme a nova senha</span>
        <input type="password" required autoComplete="new-password" value={confirma}
          onChange={(e) => setConfirma(e.target.value)} className={campo} />
      </label>
      <div className="flex flex-wrap gap-2 pt-1">
        <button type="submit" disabled={salvando}
          className="flex-1 rounded-lg bg-brand-600 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-50">
          {salvando ? 'Salvando...' : 'Salvar senha'}
        </button>
        {onCancelar && (
          <button type="button" onClick={onCancelar}
            className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-100">
            Cancelar
          </button>
        )}
        {onSair && (
          <button type="button" onClick={onSair}
            className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-100">
            Sair
          </button>
        )}
      </div>
    </form>
  )
}
