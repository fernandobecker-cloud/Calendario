import { useCallback, useEffect, useState } from 'react'
import { extrairDetalheErro, formatarData } from './sacUtils'

const PERFIS = [
  { valor: 'admin', rotulo: 'Admin', descricao: 'Tudo, inclusive editar o calendário e a aba Adm' },
  { valor: 'user', rotulo: 'Usuário', descricao: 'Abas liberadas em Permissões; calendário só leitura' },
  { valor: 'comercial', rotulo: 'Comercial', descricao: 'Resultado Geral e Resultados NPI' },
  { valor: 'sac', rotulo: 'SAC', descricao: 'Só Últimos Disparos (SAC)' },
]
const rotuloPerfil = (v) => PERFIS.find((p) => p.valor === v)?.rotulo || v

async function chamar(url, opcoes = {}) {
  const res = await fetch(url, {
    ...opcoes,
    headers: opcoes.body ? { 'Content-Type': 'application/json' } : undefined,
  })
  const payload = await res.json().catch(() => null)
  if (!res.ok) throw new Error(extrairDetalheErro(payload) || `Erro ${res.status}`)
  return payload
}

function loginSugerido(nome) {
  const partes = nome
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z\s]/g, '').trim().split(/\s+/).filter(Boolean)
  if (!partes.length) return ''
  return partes.length === 1 ? partes[0] : `${partes[0]}.${partes[partes.length - 1]}`
}

// Mostra a senha provisória uma única vez, com o texto pronto para mandar à pessoa.
function SenhaGerada({ dados, onFechar }) {
  const [copiado, setCopiado] = useState(false)
  const texto = dados.senha
    ? `Seu acesso ao Portal CRM:\n${window.location.origin}\nLogin: ${dados.login}\nSenha provisória: ${dados.senha}\nNo primeiro acesso o portal vai pedir para você criar a sua senha.`
    : `Seu acesso ao Portal CRM:\n${window.location.origin}\nLogin: ${dados.login}\nPara entrar, digite o login e clique em Continuar: você recebe um código de 6 dígitos no chat do Teams (app Workflows).`
  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(texto)
      setCopiado(true)
    } catch {
      setCopiado(false)
    }
  }
  return (
    <section className="rounded-2xl border border-emerald-300 bg-emerald-50 p-5">
      <p className="font-semibold text-emerald-900">{dados.titulo}</p>
      <p className="mt-1 text-sm text-emerald-800">
        {dados.senha
          ? <>A senha provisória aparece <b>só agora</b>. Copie e mande para a pessoa.</>
          : dados.boasVindasErro
            ? `Não consegui mandar a boas-vindas no Teams (${dados.boasVindasErro}). Copie e mande a mensagem abaixo.`
            : '✓ Mensagem de boas-vindas enviada no Teams da pessoa, com o botão para abrir o portal. Se quiser, copie também.'}
      </p>
      <pre className="mt-3 whitespace-pre-wrap break-all rounded-lg bg-white p-3 text-sm text-slate-800">{texto}</pre>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={copiar}
          className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800">
          {copiado ? 'Copiado ✓' : 'Copiar mensagem'}
        </button>
        <button type="button" onClick={onFechar}
          className="rounded-lg border border-emerald-300 px-4 py-2 text-sm font-semibold text-emerald-800 hover:bg-emerald-100">
          Fechar
        </button>
      </div>
    </section>
  )
}

export default function UsuariosPage() {
  const [dados, setDados] = useState(null)
  const [erro, setErro] = useState('')
  const [senhaGerada, setSenhaGerada] = useState(null)
  const FORM_VAZIO = { nome: '', login: '', email: '', perfil: 'user', auditoria: false, metodo: 'teams' }
  const [form, setForm] = useState(FORM_VAZIO)
  const [emailTeste, setEmailTeste] = useState('')
  const [testeTeams, setTesteTeams] = useState(null) // { ok, msg }
  const [loginEditado, setLoginEditado] = useState(false)
  const [salvando, setSalvando] = useState(false)
  const [ocupado, setOcupado] = useState('')
  const [mostrarInativos, setMostrarInativos] = useState(false)

  const carregar = useCallback(async () => {
    try {
      setDados(await chamar('/api/usuarios'))
    } catch (err) {
      setErro(err.message)
    }
  }, [])

  useEffect(() => {
    carregar()
  }, [carregar])

  const criar = async (e) => {
    e.preventDefault()
    setErro('')
    setSalvando(true)
    try {
      const r = await chamar('/api/usuarios', { method: 'POST', body: JSON.stringify(form) })
      setSenhaGerada({ titulo: `Usuário ${form.nome} criado.`, login: r.login, senha: r.senha_provisoria, boasVindasErro: r.boas_vindas_erro })
      setForm(FORM_VAZIO)
      setLoginEditado(false)
      await carregar()
    } catch (err) {
      setErro(err.message)
    } finally {
      setSalvando(false)
    }
  }

  const alterar = async (u, campos) => {
    setErro('')
    setOcupado(u.login)
    try {
      const r = await chamar(`/api/usuarios/${encodeURIComponent(u.login)}`, { method: 'PATCH', body: JSON.stringify(campos) })
      if (r.senha_provisoria) {
        setSenhaGerada({ titulo: `${u.nome} agora entra com senha.`, login: u.login, senha: r.senha_provisoria })
      } else if (campos.metodo === 'teams') {
        setSenhaGerada({ titulo: `${u.nome} agora entra com código no Teams.`, login: u.login, senha: null, boasVindasErro: r.boas_vindas_erro })
      }
      await carregar()
    } catch (err) {
      setErro(err.message)
    } finally {
      setOcupado('')
    }
  }

  const novaSenha = async (u) => {
    if (!window.confirm(`Gerar uma nova senha provisória para ${u.nome}? A senha atual dele(a) deixa de funcionar.`)) return
    setErro('')
    setOcupado(u.login)
    try {
      const r = await chamar(`/api/usuarios/${encodeURIComponent(u.login)}/senha-provisoria`, { method: 'POST' })
      setSenhaGerada({ titulo: `Nova senha provisória para ${u.nome}.`, login: r.login, senha: r.senha_provisoria })
      await carregar()
    } catch (err) {
      setErro(err.message)
    } finally {
      setOcupado('')
    }
  }

  const trocarMetodo = (u, metodo) => {
    const msg = metodo === 'senha'
      ? `Passar ${u.nome} para login com senha? O portal gera uma senha provisória.`
      : `Passar ${u.nome} para login com código no Teams? A senha atual deixa de valer.`
    if (window.confirm(msg)) alterar(u, { metodo })
  }

  const testarTeams = async (e) => {
    e.preventDefault()
    setTesteTeams(null)
    try {
      await chamar('/api/usuarios/teste-teams', { method: 'POST', body: JSON.stringify({ email: emailTeste.trim() }) })
      setTesteTeams({ ok: true, msg: 'Enviado. Confira o chat do Teams (app Workflows) desse e-mail — pode levar até 1 minuto.' })
    } catch (err) {
      setTesteTeams({ ok: false, msg: err.message })
    }
  }

  const reenviarBoasVindas = async (u) => {
    setErro('')
    setOcupado(u.login)
    try {
      await chamar(`/api/usuarios/${encodeURIComponent(u.login)}/boas-vindas`, { method: 'POST' })
      window.alert(`Boas-vindas reenviada no Teams de ${u.nome}.`)
    } catch (err) {
      setErro(err.message)
    } finally {
      setOcupado('')
    }
  }

  const desativar = (u) => {
    if (!window.confirm(`Desativar ${u.nome}? A pessoa é desconectada na hora e não consegue mais entrar.`)) return
    alterar(u, { ativo: false })
  }

  const itens = (dados?.itens || []).filter((u) => mostrarInativos || u.ativo)
  const inativos = (dados?.itens || []).filter((u) => !u.ativo).length
  const campo = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900'

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
        <h2 className="text-lg font-semibold text-slate-900">Usuários</h2>
        <p className="mt-1 text-sm text-slate-600">
          Um login por pessoa. Quem tem Teams da empresa entra com um código que chega no Teams, sem senha; para quem é
          de fora, escolha "Senha" e o portal gera uma senha provisória.
          {dados?.logins_fixos?.length > 0 && (
            <> Os logins compartilhados ({dados.logins_fixos.join(', ')}) continuam funcionando até serem desligados no Render.</>
          )}
        </p>

        <form onSubmit={criar} className="mt-5 grid gap-3 md:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm text-slate-600">
            Nome
            <input required minLength={2} value={form.nome} className={campo}
              onChange={(e) => {
                const nome = e.target.value
                setForm((f) => ({ ...f, nome, login: loginEditado ? f.login : loginSugerido(nome) }))
              }} />
          </label>
          <label className="flex flex-col gap-1 text-sm text-slate-600">
            Login
            <input required minLength={3} value={form.login} className={campo} autoCapitalize="none"
              onChange={(e) => { setLoginEditado(true); setForm((f) => ({ ...f, login: e.target.value.toLowerCase() })) }} />
          </label>
          <label className="flex flex-col gap-1 text-sm text-slate-600">
            Como entra
            <select value={form.metodo} className={campo}
              onChange={(e) => setForm((f) => ({ ...f, metodo: e.target.value }))}>
              <option value="teams">Código no Teams (sem senha)</option>
              <option value="senha">Senha (para quem não tem Teams da empresa)</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm text-slate-600">
            E-mail corporativo {form.metodo === 'teams' ? '' : '(opcional)'}
            <input type="email" required={form.metodo === 'teams'} value={form.email} className={campo} placeholder="nome@iplace.com.br"
              onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} />
            {form.metodo === 'teams' && <span className="text-xs text-slate-400">O código de acesso chega no Teams deste e-mail.</span>}
          </label>
          <label className="flex flex-col gap-1 text-sm text-slate-600">
            Perfil
            <select value={form.perfil} className={campo}
              onChange={(e) => setForm((f) => ({ ...f, perfil: e.target.value }))}>
              {PERFIS.map((p) => <option key={p.valor} value={p.valor}>{p.rotulo} — {p.descricao}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm text-slate-700 md:self-end md:pb-2">
            <input type="checkbox" checked={form.auditoria}
              onChange={(e) => setForm((f) => ({ ...f, auditoria: e.target.checked }))} />
            Acesso à aba Auditoria
          </label>
          <div className="md:col-span-2">
            <button type="submit" disabled={salvando}
              className="w-full rounded-lg bg-slate-900 px-5 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50 sm:w-auto">
              {salvando ? 'Criando...' : 'Criar usuário'}
            </button>
          </div>
        </form>
        {erro && <p className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-700">{erro}</p>}
      </section>

      {senhaGerada && <SenhaGerada dados={senhaGerada} onFechar={() => setSenhaGerada(null)} />}

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Testar mensagem no Teams</h3>
        <p className="mt-1 text-sm text-slate-600">
          Confere se o fluxo do Teams (variável TEAMS_WEBHOOK_SENHA no Render) está entregando as mensagens.
        </p>
        <form onSubmit={testarTeams} className="mt-3 flex flex-col gap-2 sm:flex-row">
          <input type="email" required value={emailTeste} onChange={(e) => setEmailTeste(e.target.value)}
            placeholder="seu.email@iplace.com.br" className={`${campo} sm:max-w-xs`} />
          <button type="submit"
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100">
            Enviar teste
          </button>
        </form>
        {testeTeams && (
          <p className={`mt-3 rounded-lg px-4 py-2 text-sm ${testeTeams.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-700'}`}>
            {testeTeams.msg}
          </p>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft md:p-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
            Cadastrados ({(dados?.itens || []).length - inativos} ativos)
          </h3>
          {inativos > 0 && (
            <label className="flex items-center gap-2 text-xs text-slate-500">
              <input type="checkbox" checked={mostrarInativos} onChange={(e) => setMostrarInativos(e.target.checked)} />
              Mostrar desativados ({inativos})
            </label>
          )}
        </div>
        {!itens.length ? (
          <p className="text-sm text-slate-500">Nenhum usuário cadastrado ainda.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {itens.map((u) => (
              <li key={u.login} className={`flex flex-col gap-3 py-3 lg:flex-row lg:items-center ${u.ativo ? '' : 'opacity-60'}`}>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-slate-900">
                    {u.nome} <span className="text-xs font-normal text-slate-400">{u.login}</span>
                    {!u.ativo && <span className="ml-2 rounded bg-slate-200 px-1.5 py-0.5 text-xs text-slate-600">desativado</span>}
                    {u.ativo && u.metodo === 'senha' && u.trocar_senha && (
                      <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-800">aguardando 1º acesso</span>
                    )}
                  </p>
                  <p className="truncate text-xs text-slate-500">
                    {u.metodo === 'teams' ? 'código no Teams' : 'senha'} · {u.email || 'sem e-mail'} · último acesso: {u.ultimo_acesso ? formatarData(u.ultimo_acesso) : 'nunca'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select value={u.perfil} disabled={!u.ativo || ocupado === u.login}
                    onChange={(e) => alterar(u, { perfil: e.target.value })}
                    className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm">
                    {PERFIS.map((p) => <option key={p.valor} value={p.valor}>{rotuloPerfil(p.valor)}</option>)}
                  </select>
                  <label className="flex items-center gap-1 text-xs text-slate-600">
                    <input type="checkbox" checked={u.auditoria} disabled={!u.ativo || ocupado === u.login}
                      onChange={(e) => alterar(u, { auditoria: e.target.checked })} />
                    Auditoria
                  </label>
                  {u.ativo ? (
                    <>
                      {u.metodo === 'senha' ? (
                        <>
                          <button type="button" onClick={() => novaSenha(u)} disabled={ocupado === u.login}
                            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100">
                            Nova senha provisória
                          </button>
                          <button type="button" onClick={() => trocarMetodo(u, 'teams')} disabled={ocupado === u.login || !u.email}
                            title={u.email ? '' : 'Cadastre o e-mail antes'}
                            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50">
                            Usar código no Teams
                          </button>
                        </>
                      ) : (
                        <>
                          <button type="button" onClick={() => reenviarBoasVindas(u)} disabled={ocupado === u.login}
                            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100">
                            Reenviar boas-vindas
                          </button>
                          <button type="button" onClick={() => trocarMetodo(u, 'senha')} disabled={ocupado === u.login}
                            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100">
                            Usar senha
                          </button>
                        </>
                      )}
                      <button type="button" onClick={() => desativar(u)} disabled={ocupado === u.login}
                        className="rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-50">
                        Desativar
                      </button>
                    </>
                  ) : (
                    <button type="button" onClick={() => alterar(u, { ativo: true })} disabled={ocupado === u.login}
                      className="rounded-lg border border-emerald-300 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50">
                      Reativar
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
