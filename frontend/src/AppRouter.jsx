import { useCallback, useEffect, useRef, useState } from 'react'
import { BrowserRouter, NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import App from './App'
import { clearCredentials, isStoredAuthenticated, logoutServer } from './auth'
import GanttPage from './components/gantt/GanttPage'
import ResultadoGeralPage from './components/ResultadoGeralPage'
import AdmPage from './components/AdmPage'
import EmarsysPage from './components/EmarsysPage'
import ResultadosNpiPage from './components/ResultadosNpiPage'
import ReceitaPosDisparoPage from './components/ReceitaPosDisparoPage'
import SacUltimosDisparosPage from './components/SacUltimosDisparosPage'
import CatalogoAgentePage from './components/CatalogoAgentePage'
import FilasPage from './components/FilasPage'
import LoginPage from './components/LoginPage'
import TrocarSenha from './components/TrocarSenha'

// "perfil: true" = aba liberada pelo perfil (Adm > Perfis de acesso); as demais são só do admin.
const ALL_TABS = [
  { to: '/resultado-geral', label: 'Resultado Geral', key: 'resultado-geral', perfil: true },
  { to: '/resultados-npi', label: 'Resultados NPI', key: 'resultados-npi', perfil: true },
  { to: '/sac-disparos', label: 'Últimos Disparos (SAC)', key: 'sac-disparos', perfil: true },
  { to: '/calendario', label: 'Calendário', key: 'calendario', perfil: true },
  { to: '/gantt', label: 'Projetos', key: 'projetos', perfil: true },
  { to: '/adm', label: 'Adm', key: 'adm' },
  { to: '/emarsys', label: 'Emarsys', key: 'emarsys' },
  { to: '/receita-pos-disparo', label: 'Receita Pós-Disparo', key: 'receita-pos-disparo' },
  { to: '/catalogo-agente', label: 'Catálogo do Agente', key: 'catalogo-agente' },
  { to: '/filas-atendimento', label: 'Filas', key: 'filas' },
]

function podeVer(tab, role, abas) {
  if (role === 'admin') return true
  return Boolean(tab.perfil && abas?.includes(tab.key))
}

// Sem uso por 12 h, desconecta (mesmo prazo da sessão no servidor). Vale para todos os perfis.
const INACTIVITY_MS = 12 * 60 * 60 * 1000

const ACTIVITY_EVENTS = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'click']

function TopNavigation({ currentRole, abas, currentUsername, nome, loginIndividual, onTrocarSenha, onLogout }) {
  const visibleTabs = ALL_TABS.filter((tab) => podeVer(tab, currentRole, abas))

  const location = useLocation()
  const [menuAberto, setMenuAberto] = useState(false)
  useEffect(() => setMenuAberto(false), [location.pathname])
  const abaAtual = visibleTabs.find((tab) => location.pathname.startsWith(tab.to))

  const classeAba = ({ isActive }) =>
    `rounded-full px-4 py-1.5 text-sm font-semibold transition ${
      isActive ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
    }`

  return (
    <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/85 backdrop-blur">
      <div className="mx-auto flex w-full max-w-7xl items-center gap-2 px-4 py-3 md:px-6 lg:px-8">
        {/* Celular: aba atual + botão que abre a lista de abas */}
        <button
          type="button"
          onClick={() => setMenuAberto((v) => !v)}
          aria-expanded={menuAberto}
          aria-label="Abrir menu"
          className="flex min-w-0 flex-1 items-center gap-2 text-left md:hidden"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-200 text-lg text-slate-700">
            {menuAberto ? '✕' : '☰'}
          </span>
          <span className="truncate text-sm font-semibold text-slate-900">{abaAtual?.label || 'Menu'}</span>
        </button>

        {/* Computador: abas em linha */}
        <div className="hidden flex-1 flex-wrap items-center gap-2 md:flex">
          {visibleTabs.map((tab) => (
            <NavLink key={tab.to} to={tab.to} className={classeAba}>
              {tab.label}
            </NavLink>
          ))}
        </div>

        <div className="flex shrink-0 items-center gap-3">
          {currentUsername && (
            loginIndividual ? (
              <button
                type="button"
                onClick={onTrocarSenha}
                title="Trocar senha"
                className="hidden text-xs text-slate-500 hover:text-slate-900 hover:underline sm:block"
              >
                {nome || currentUsername}
              </button>
            ) : (
              <span className="hidden text-xs text-slate-400 sm:block">{nome || currentUsername}</span>
            )
          )}
          <button
            type="button"
            onClick={onLogout}
            className="rounded-full border border-slate-200 px-3 py-1.5 text-sm font-semibold text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
          >
            Sair
          </button>
        </div>
      </div>

      {menuAberto && (
        <nav className="max-h-[70vh] overflow-y-auto border-t border-slate-200 bg-white px-4 py-2 shadow-lg md:hidden">
          {visibleTabs.map((tab) => (
            <NavLink
              key={tab.to}
              to={tab.to}
              onClick={() => setMenuAberto(false)}
              className={({ isActive }) =>
                `block rounded-lg px-4 py-3 text-sm font-semibold ${
                  isActive ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
                }`
              }
            >
              {tab.label}
            </NavLink>
          ))}
          {loginIndividual && (
            <button
              type="button"
              onClick={() => { setMenuAberto(false); onTrocarSenha() }}
              className="mt-1 block w-full rounded-lg border-t border-slate-100 px-4 py-3 text-left text-sm font-semibold text-slate-500 hover:bg-slate-100"
            >
              Trocar senha ({nome || currentUsername})
            </button>
          )}
        </nav>
      )}
    </header>
  )
}

export default function AppRouter() {
  const [authState, setAuthState] = useState('loading')
  const [currentRole, setCurrentRole] = useState(null)
  const [currentUsername, setCurrentUsername] = useState(null)
  const [perfil, setPerfil] = useState(null) // { nome, abas, edita_calendario, trocar_senha, login_individual }
  const [trocandoSenha, setTrocandoSenha] = useState(false)
  const [sessionMessage, setSessionMessage] = useState(null)
  const inactivityTimer = useRef(null)

  const handleLogout = useCallback((reason = null) => {
    if (reason === 'expirada') clearCredentials()
    else logoutServer()
    if (inactivityTimer.current) {
      clearTimeout(inactivityTimer.current)
      inactivityTimer.current = null
    }
    setCurrentRole(null)
    setCurrentUsername(null)
    setPerfil(null)
    setTrocandoSenha(false)
    setSessionMessage(
      reason === 'inactivity'
        ? 'Sessão encerrada por inatividade. Entre novamente para continuar.'
        : reason === 'expirada'
          ? 'Sua sessão expirou. Entre novamente para continuar.'
          : null
    )
    setAuthState('unauthenticated')
  }, [])

  const resetInactivityTimer = useCallback(() => {
    if (inactivityTimer.current) clearTimeout(inactivityTimer.current)
    inactivityTimer.current = setTimeout(() => handleLogout('inactivity'), INACTIVITY_MS)
  }, [handleLogout])

  // Liga/desliga o timer de inatividade conforme o estado de autenticacao
  useEffect(() => {
    if (authState !== 'authenticated') {
      if (inactivityTimer.current) {
        clearTimeout(inactivityTimer.current)
        inactivityTimer.current = null
      }
      return
    }

    ACTIVITY_EVENTS.forEach((evt) =>
      window.addEventListener(evt, resetInactivityTimer, { passive: true })
    )
    resetInactivityTimer()

    return () => {
      ACTIVITY_EVENTS.forEach((evt) =>
        window.removeEventListener(evt, resetInactivityTimer)
      )
      if (inactivityTimer.current) {
        clearTimeout(inactivityTimer.current)
        inactivityTimer.current = null
      }
    }
  }, [authState, resetInactivityTimer])

  const checkAuth = useCallback(async () => {
    if (!isStoredAuthenticated()) {
      setAuthState('unauthenticated')
      return
    }
    try {
      const res = await fetch('/api/me')
      if (!res.ok) {
        clearCredentials()
        setAuthState('unauthenticated')
        return
      }
      const me = await res.json()
      setCurrentRole(me.role)
      setCurrentUsername(me.username)
      setPerfil(me)
      setAuthState('authenticated')
    } catch {
      clearCredentials()
      setAuthState('unauthenticated')
    }
  }, [])

  useEffect(() => {
    checkAuth()
  }, [checkAuth])

  const handleLogin = useCallback(async (me) => {
    setSessionMessage(null)
    setCurrentUsername(me.username)
    setCurrentRole(me.role)
    setPerfil(me)
    setAuthState('authenticated')
  }, [])

  // Qualquer chamada /api com 401 (sessão vencida ou usuário desativado) volta ao login.
  useEffect(() => {
    const aoExpirar = () => handleLogout('expirada')
    window.addEventListener('sessao-expirada', aoExpirar)
    return () => window.removeEventListener('sessao-expirada', aoExpirar)
  }, [handleLogout])

  const senhaTrocada = useCallback(() => {
    setTrocandoSenha(false)
    setPerfil((p) => ({ ...p, trocar_senha: false }))
  }, [])

  if (authState === 'loading') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <p className="text-sm text-slate-400">Carregando...</p>
      </div>
    )
  }

  if (authState === 'unauthenticated') {
    return <LoginPage onLogin={handleLogin} sessionMessage={sessionMessage} />
  }

  // Senha provisória: só libera o portal depois de criar a senha.
  if (perfil?.trocar_senha) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
        <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-soft">
          <TrocarSenha obrigatoria nome={perfil.nome} onConcluido={senhaTrocada} onSair={() => handleLogout()} />
        </div>
      </div>
    )
  }

  const abas = perfil?.abas || []
  const pode = (key) => podeVer(ALL_TABS.find((t) => t.key === key), currentRole, abas)
  const primeiraAba = ALL_TABS.find((t) => podeVer(t, currentRole, abas))

  return (
    <BrowserRouter>
      <div className="min-h-screen bg-slate-50">
        <TopNavigation
          currentRole={currentRole}
          abas={abas}
          currentUsername={currentUsername}
          nome={perfil?.nome}
          loginIndividual={Boolean(perfil?.login_individual && perfil?.metodo === 'senha')}
          onTrocarSenha={() => setTrocandoSenha(true)}
          onLogout={() => handleLogout()}
        />
        {trocandoSenha && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
            <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl">
              <TrocarSenha onConcluido={senhaTrocada} onCancelar={() => setTrocandoSenha(false)} />
            </div>
          </div>
        )}
        {!primeiraAba ? (
          <div className="mx-auto max-w-md px-4 py-16 text-center">
            <p className="text-lg font-semibold text-slate-900">Seu perfil ainda não tem nenhuma aba liberada.</p>
            <p className="mt-2 text-sm text-slate-500">Peça ao admin do portal para liberar o acesso.</p>
          </div>
        ) : (
          <Routes>
            {(() => {
              // Cada aba só abre se o perfil liberar; o resto volta para a primeira aba liberada.
              const inicio = primeiraAba.to
              const tela = (key, elemento) => (pode(key) ? elemento : <Navigate to={inicio} replace />)
              return (
                <>
                  <Route path="/" element={<Navigate to={inicio} replace />} />
                  <Route path="/campanhas" element={<Navigate to="/calendario" replace />} />
                  <Route path="/calendario" element={tela('calendario', <App />)} />
                  <Route path="/gantt" element={tela('projetos', <GanttPage currentRole={currentRole} />)} />
                  <Route path="/resultado-geral" element={tela('resultado-geral', <ResultadoGeralPage currentRole={currentRole} />)} />
                  <Route path="/resultados-npi" element={tela('resultados-npi', <ResultadosNpiPage currentRole={currentRole} />)} />
                  <Route path="/sac-disparos" element={tela('sac-disparos', <SacUltimosDisparosPage />)} />
                  <Route path="/adm" element={tela('adm', <AdmPage />)} />
                  <Route path="/emarsys" element={tela('emarsys', <EmarsysPage />)} />
                  <Route path="/receita-pos-disparo" element={tela('receita-pos-disparo', <ReceitaPosDisparoPage />)} />
                  <Route path="/catalogo-agente" element={tela('catalogo-agente', <CatalogoAgentePage />)} />
                  <Route path="/filas-atendimento" element={tela('filas', <FilasPage admin />)} />
                  <Route path="*" element={<Navigate to={inicio} replace />} />
                </>
              )
            })()}
          </Routes>
        )}
      </div>
    </BrowserRouter>
  )
}
