import { useCallback, useEffect, useState } from 'react'
import { BrowserRouter, NavLink, Navigate, Route, Routes } from 'react-router-dom'
import { api, limparCredenciais, temCredenciais } from './auth'
import LoginPage from './pages/LoginPage'
import InicioPage from './pages/InicioPage'
import UsuariosPage from './pages/UsuariosPage'
import MinhaSenhaPage from './pages/MinhaSenhaPage'

// Para criar uma aba nova: crie a pagina em src/pages e acrescente aqui.
const ABAS = [
  { to: '/', label: 'Início', elemento: <InicioPage />, so_admin: false },
  { to: '/usuarios', label: 'Usuários', elemento: <UsuariosPage />, so_admin: true },
]

function Topo({ usuario, onSair }) {
  const abas = ABAS.filter((a) => !a.so_admin || usuario.role === 'admin')
  return (
    <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/85 backdrop-blur">
      <div className="mx-auto flex w-full max-w-7xl flex-wrap items-center gap-2 px-4 py-3 md:px-6">
        <span className="mr-4 text-sm font-semibold text-slate-800">Merchandising</span>
        <nav className="flex flex-1 flex-wrap gap-1">
          {abas.map((a) => (
            <NavLink
              key={a.to}
              to={a.to}
              end
              className={({ isActive }) =>
                `rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                  isActive ? 'bg-brand-500 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`
              }
            >
              {a.label}
            </NavLink>
          ))}
        </nav>
        <NavLink to="/minha-senha" className="text-xs text-slate-500 hover:text-slate-800">
          {usuario.username}
        </NavLink>
        <button onClick={onSair} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-100">
          Sair
        </button>
      </div>
    </header>
  )
}

export default function App() {
  const [usuario, setUsuario] = useState(null)
  const [carregando, setCarregando] = useState(temCredenciais())

  const sair = useCallback(() => {
    limparCredenciais()
    setUsuario(null)
  }, [])

  // Reabre a sessao salva (sessionStorage) ao recarregar a pagina.
  useEffect(() => {
    if (!temCredenciais()) return
    api('/api/me')
      .then(setUsuario)
      .catch(sair)
      .finally(() => setCarregando(false))
  }, [sair])

  if (carregando) {
    return <div className="flex min-h-screen items-center justify-center text-sm text-slate-500">Carregando…</div>
  }
  if (!usuario) return <LoginPage onLogin={setUsuario} />

  return (
    <BrowserRouter>
      <Topo usuario={usuario} onSair={sair} />
      <main className="mx-auto w-full max-w-7xl px-4 py-6 md:px-6">
        <Routes>
          {ABAS.filter((a) => !a.so_admin || usuario.role === 'admin').map((a) => (
            <Route key={a.to} path={a.to} element={a.elemento} />
          ))}
          <Route path="/minha-senha" element={<MinhaSenhaPage usuario={usuario} />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </BrowserRouter>
  )
}
