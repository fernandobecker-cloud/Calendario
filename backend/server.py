"""Backend FastAPI para o CRM Campaign Planner."""

from __future__ import annotations

import os
import re
import secrets
import unicodedata
from base64 import b64decode
from datetime import date
from pathlib import Path
from typing import Any, Literal

from fastapi import Body, Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend.services import calendario
from backend.services import usuarios
from backend.ga4_client import (
    get_crm_assisted_conversions,
    get_abandoned_cart_coupon_orders,
    get_automation_revenue_by_campaign,
    get_coupon_actions,
    get_coupon_orders,
    get_crm_ltv,
    get_crm_monthly_report,
    get_crm_period_report,
    get_crm_range_report,
    get_item_sales,
    get_sessions_yesterday,
)
from backend.vendas_npi_skus import VENDAS_NPI_SKUS
from backend.ga4_funnel import get_crm_funnel
from backend.routers.projects import router as projects_router
from backend.routes.open_data import router as open_data_router
from backend.routes.emarsys_segments import router as emarsys_segments_router
from backend.routes.npi_resultados import router as npi_resultados_router
from backend.routes.carga_vendas import router as carga_vendas_router
from backend.routes.cupons_voucher import router as cupons_voucher_router
from backend.routes.relatorio_apple import router as relatorio_apple_router
from backend.routes.agente_catalogo import router as agente_catalogo_router
from backend.routes.usuarios import perfis_router, router as usuarios_router
from backend.routes.eventos_externos import router as eventos_externos_router
from backend.routes.whatsapp_respostas import router as whatsapp_respostas_router, webhook_router as sinch_webhook_router

BASE_DIR = Path(__file__).resolve().parent
ROOT_DIR = BASE_DIR.parent
FRONTEND_DIR = ROOT_DIR / "frontend"
FRONTEND_DIST_DIR = FRONTEND_DIR / "dist"

AUTH_USERNAME = os.getenv("AUTH_USERNAME", "").strip()
AUTH_PASSWORD = os.getenv("AUTH_PASSWORD", "").strip()
AUTH_USERNAME_2 = os.getenv("AUTH_USERNAME_2", "").strip()
AUTH_PASSWORD_2 = os.getenv("AUTH_PASSWORD_2", "").strip()
# Terceiro login fixo via env var, role "comercial" — visibilidade de abas é restrita
# no frontend (AppRouter.jsx) a Resultado Geral + Captação de Leads, hardcoded por role,
# (as abas de cada perfil ficam na tabela perfis — Adm > Perfis de acesso).
AUTH_USERNAME_3 = os.getenv("AUTH_USERNAME_3", "").strip()
AUTH_PASSWORD_3 = os.getenv("AUTH_PASSWORD_3", "").strip()
# Quarto login fixo via env var, role "sac" — só enxerga a aba "Últimos
# Disparos (SAC)" (mesmo padrão de restrição de aba por role do "comercial"
# acima), sem acesso a mais nada do portal.
AUTH_USERNAME_4 = os.getenv("AUTH_USERNAME_4", "").strip()
AUTH_PASSWORD_4 = os.getenv("AUTH_PASSWORD_4", "").strip()
AUTH_MODE = os.getenv("AUTH_MODE", "multi").strip().lower()

USERNAME_PATTERN = re.compile(r"^[a-z0-9._-]+$")
PASSWORD_MIN_LENGTH = 6

app = FastAPI(title="CRM Campaign Planner API")
app.include_router(projects_router)
app.include_router(open_data_router)
app.include_router(emarsys_segments_router)
app.include_router(npi_resultados_router)
app.include_router(carga_vendas_router)
app.include_router(cupons_voucher_router)
app.include_router(relatorio_apple_router)
app.include_router(agente_catalogo_router)
app.include_router(usuarios_router)
app.include_router(perfis_router)
app.include_router(eventos_externos_router)
app.include_router(whatsapp_respostas_router)
app.include_router(sinch_webhook_router)


@app.on_event("startup")
def _iniciar_alertas_das_filas() -> None:
    # Alertas de fila alta no Teams (ficam parados enquanto estiverem desligados na aba Filas).
    from backend.services import filas_alertas
    filas_alertas.iniciar()


@app.on_event("startup")
def _iniciar_sincronizacao_de_cupons() -> None:
    # Copia os cupons do voucher omnicanal da Emarsys para o BigQuery (consulta do SAC).
    from backend.services import cupons_voucher
    cupons_voucher.iniciar()


@app.on_event("startup")
def _iniciar_status_automatico() -> None:
    # Campanha do calendário com envio detectado na Emarsys passa sozinha para "Finalizada".
    from backend.services import status_automatico
    status_automatico.iniciar()


def is_single_auth_mode() -> bool:
    return AUTH_MODE in {"single", "simple"}


def has_env_auth() -> bool:
    """Algum login fixo (usuario + senha) nas variaveis de ambiente. Cada par vale sozinho:
    da para deixar so o de admin (AUTH_USERNAME_2) e tirar os compartilhados."""
    pares = ((AUTH_USERNAME, AUTH_PASSWORD), (AUTH_USERNAME_2, AUTH_PASSWORD_2),
             (AUTH_USERNAME_3, AUTH_PASSWORD_3), (AUTH_USERNAME_4, AUTH_PASSWORD_4))
    return any(u and p for u, p in pares)


class UpdatePasswordPayload(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=1, max_length=128)


class LoginPayload(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)


class LoginInicioPayload(BaseModel):
    username: str = Field(min_length=1, max_length=64)


class LoginCodigoPayload(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    codigo: str = Field(min_length=6, max_length=6, pattern=r"^\d{6}$")


class AuthUser(BaseModel):
    username: str
    role: str  # "admin" ou o id de um perfil (tabela perfis: user, comercial, sac ou criados no Adm)
    nome: str = ""
    abas: list[str] = []
    edita_calendario: bool = False
    perfil_nome: str = ""
    trocar_senha: bool = False
    origem: Literal["fixo", "banco"] = "fixo"
    metodo: Literal["senha", "teams"] = "senha"


def parse_allowed_origins() -> list[str]:
    """Lê CORS_ALLOWED_ORIGINS do ambiente (csv) com fallback local."""
    raw = os.getenv("CORS_ALLOWED_ORIGINS", "").strip()
    if raw:
        return [origin.strip() for origin in raw.split(",") if origin.strip()]
    return ["http://127.0.0.1:8000", "http://localhost:8000"]


app.add_middleware(
    CORSMiddleware,
    allow_origins=parse_allowed_origins(),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def normalize_username(username: str) -> str:
    normalized = username.strip().lower()
    if not normalized:
        raise ValueError("Usuario vazio")
    if not USERNAME_PATTERN.fullmatch(normalized):
        raise ValueError("Use apenas letras, numeros, ponto, underline e hifen")
    return normalized


def is_auth_enabled() -> bool:
    """Login exigido sempre que houver login fixo (variaveis de ambiente) ou usuario cadastrado.
    Nao depende do AUTH_MODE: com AUTH_MODE=single e sem AUTH_USERNAME, o portal ficava aberto."""
    if has_env_auth():
        return True
    # No Render nunca abre sem login, nem se o banco de usuarios sumir (disco vazio).
    if os.getenv("RENDER"):
        return True
    return bool(usuarios.listar())


def parse_basic_credentials(authorization_header: str | None) -> tuple[str, str] | None:
    if not authorization_header or not authorization_header.startswith("Basic "):
        return None

    encoded_credentials = authorization_header[6:].strip()
    if not encoded_credentials:
        return None

    try:
        decoded_bytes = b64decode(encoded_credentials, validate=True)
        decoded_credentials = decoded_bytes.decode("utf-8")
    except Exception:
        return None

    username, separator, password = decoded_credentials.partition(":")
    if not separator:
        return None

    return username, password


def authenticate_fixed_user(username_raw: str, password: str) -> AuthUser | None:
    """Logins fixos das variaveis de ambiente (acesso de emergencia / migracao)."""
    # Modo single (antigo): AUTH_USERNAME e o admin. Sem ele, segue para os outros logins fixos.
    if is_single_auth_mode() and AUTH_USERNAME and AUTH_PASSWORD:
        try:
            username = normalize_username(username_raw)
            expected_username = normalize_username(AUTH_USERNAME)
        except ValueError:
            return None
        if secrets.compare_digest(username, expected_username):
            if secrets.compare_digest(password, AUTH_PASSWORD):
                return AuthUser(username=expected_username, role="admin")
            return None

    if has_env_auth():
        try:
            username = normalize_username(username_raw)
        except ValueError:
            return None

        try:
            expected_admin = normalize_username(AUTH_USERNAME_2) if AUTH_PASSWORD_2 else None
        except ValueError:
            expected_admin = None

        if expected_admin and secrets.compare_digest(username, expected_admin):
            if secrets.compare_digest(password, AUTH_PASSWORD_2):
                return AuthUser(username=expected_admin, role="admin")
            return None

        if AUTH_USERNAME_3 and AUTH_PASSWORD_3:
            try:
                expected_comercial = normalize_username(AUTH_USERNAME_3)
            except ValueError:
                expected_comercial = None

            if expected_comercial and secrets.compare_digest(username, expected_comercial):
                if secrets.compare_digest(password, AUTH_PASSWORD_3):
                    return AuthUser(username=expected_comercial, role="comercial")
                return None

        if AUTH_USERNAME_4 and AUTH_PASSWORD_4:
            try:
                expected_sac = normalize_username(AUTH_USERNAME_4)
            except ValueError:
                expected_sac = None

            if expected_sac and secrets.compare_digest(username, expected_sac):
                if secrets.compare_digest(password, AUTH_PASSWORD_4):
                    return AuthUser(username=expected_sac, role="sac")
                return None

        if not AUTH_PASSWORD:
            return None
        try:
            expected_viewer = normalize_username(AUTH_USERNAME)
        except ValueError:
            return None

        if secrets.compare_digest(username, expected_viewer) and secrets.compare_digest(password, AUTH_PASSWORD):
            return AuthUser(username=expected_viewer, role="user")

        return None

    return None


def authenticate_user(username_raw: str, password: str) -> AuthUser | None:
    """Login fixo primeiro; senao, usuario individual do banco."""
    fixo = authenticate_fixed_user(username_raw, password)
    if fixo:
        return fixo
    if is_single_auth_mode():
        return None
    try:
        username = normalize_username(username_raw)
    except ValueError:
        return None
    row = usuarios.autenticar(username, password)
    if row is None:
        return None
    return _user_from_row(row)


def _user_from_row(row: Any) -> AuthUser:
    return AuthUser(username=row["login"], role=row["perfil"], nome=row["nome"],
                    trocar_senha=bool(row["trocar_senha"]), origem="banco", metodo=row["metodo"])


def _is_fixed_username(username: str) -> bool:
    nomes = {n.strip().lower() for n in (AUTH_USERNAME, AUTH_USERNAME_2, AUTH_USERNAME_3, AUTH_USERNAME_4) if n}
    return username in nomes


def _user_from_session(token: str) -> AuthUser | None:
    dono = usuarios.sessao(token)
    if dono is None:
        return None
    # Sessao de login fixo cujo login saiu das variaveis do Render: nao vale mais (antes valia ate expirar).
    if dono["origem"] == "fixo" and not _is_fixed_username(str(dono["login"]).lower()):
        return None
    return AuthUser(username=dono["login"], role=dono["perfil"], nome=dono["nome"],
                    trocar_senha=dono["trocar_senha"], origem=dono["origem"], metodo=dono["metodo"])


def _com_perfil(user: AuthUser) -> AuthUser:
    """Preenche abas / edicao do calendario a partir do perfil (admin ve e edita tudo)."""
    if user.role == "admin":
        user.abas = [k for k, _ in usuarios.ABAS]
        user.edita_calendario = True
        user.perfil_nome = "Admin"
        return user
    perfil = usuarios.buscar_perfil(user.role)
    user.abas = perfil["abas"] if perfil else []
    user.edita_calendario = bool(perfil and perfil["edita_calendario"])
    user.perfil_nome = perfil["nome"] if perfil else ""
    return user


# Dados de cada aba: quem nao e admin so acessa se o perfil liberar a aba.
# (A ordem importa: o primeiro prefixo que bater decide.) "adm" = so admin (nenhum perfil tem essa aba).
# Em /api/open-data so passa o que as abas de perfil usam; o resto (Perfil do Cliente, Base SMS,
# exportacoes, Explorador de Tabelas...) e das telas do Adm.
_SO_ADMIN = "adm"
_ROTAS_POR_ABA: tuple[tuple[str, str], ...] = (
    ("/api/open-data/emarsys/ultimos-disparos", "sac-disparos"),  # inclui ultimos-disparos-email
    ("/api/open-data/comercial/garantia-estendida", "sac-disparos"),
    ("/api/open-data/npi", "resultados-npi"),
    ("/api/open-data/campanha-detalhe", "calendario"),  # inclui campanha-detalhe-omni
    *((f"/api/open-data/emarsys/{rota}", "resultado-geral") for rota in (
        "monthly-revenue", "daily-revenue", "data-delay", "conversao-7dias", "receita-atribuida-canal",
        "atribuida-top-produtos", "atribuida-top-categorias", "audit-receita-por-campanha",
    )),
    ("/api/open-data/", _SO_ADMIN),
    ("/api/relatorio-apple", "resultados-npi"),
    ("/api/projects", "projetos"),
    ("/api/tasks", "projetos"),
    ("/api/events", "calendario"),
    ("/api/ga4/", "resultado-geral"),
)


def _aba_da_rota(path: str) -> str | None:
    for prefixo, aba in _ROTAS_POR_ABA:
        if path.startswith(prefixo):
            return aba
    return None


def _autenticar_basic(username: str, password: str) -> AuthUser | str | None:
    """Basic Auth (scripts) com o mesmo bloqueio do /api/login: 5 erros travam o login por 10 min."""
    chave = usuarios.resolver_login(username)
    if usuarios.bloqueado(chave):
        return "bloqueado"
    user = authenticate_user(chave, password)
    if user is None:
        usuarios.registra_erro(chave)
        return None
    usuarios.limpa_erros(chave)
    return user


def unauthorized_response() -> Response:
    # Sem "WWW-Authenticate: Basic": o navegador nao deve abrir a janelinha de login dele.
    return Response(status_code=401, content="Unauthorized")


# Com senha provisoria, a pessoa so consegue trocar a senha (ou sair).
_ROTAS_DURANTE_TROCA = {"/api/me", "/api/me/password", "/api/logout"}


_CABECALHOS_SEGURANCA = {
    "X-Frame-Options": "SAMEORIGIN",  # nao abre dentro de site de terceiros (clickjacking)
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Strict-Transport-Security": "max-age=31536000",  # navegador so usa HTTPS
}


@app.middleware("http")
async def basic_auth_middleware(request: Request, call_next: Any) -> Response:
    """Protege endpoints /api com Basic Auth; frontend (HTML/assets) carrega sem auth."""
    request.state.auth_user = None

    if not request.url.path.startswith("/api"):
        return await call_next(request)

    # A API do agente de IA le a planilha da campanha e a configuracao do
    # televendas e manda os eventos das filas por aqui com o proprio token
    # (AGENTE_API_TOKEN), conferido na rota.
    if request.url.path in ("/api/agente-ia/planilha/feed", "/api/agente-ia/televendas/config",
                            "/api/agente-ia/fila/eventos", "/api/agente-ia/campanhas/status"):
        return await call_next(request)

    # Painel das filas por link, sem login: a chave do link e conferida na rota.
    if request.url.path.startswith("/api/publico/"):
        return await call_next(request)

    # O proprio login (confere a senha na rota e devolve a sessao).
    if request.url.path in ("/api/login", "/api/login/iniciar", "/api/login/codigo"):
        return await call_next(request)

    if not is_auth_enabled():
        return await call_next(request)

    from starlette.concurrency import run_in_threadpool

    header = request.headers.get("Authorization") or ""
    auth_user: AuthUser | None = None
    if header.startswith("Bearer "):
        auth_user = await run_in_threadpool(_user_from_session, header[7:].strip())
    else:
        # Basic continua aceito (scripts e compatibilidade); o portal usa a sessao.
        credentials = parse_basic_credentials(header)
        if credentials:
            auth_user = await run_in_threadpool(_autenticar_basic, *credentials)
            if auth_user == "bloqueado":
                return Response(status_code=429, content='{"detail":"Muitas tentativas. Aguarde 10 minutos."}',
                                media_type="application/json")
    if not auth_user:
        return unauthorized_response()

    if auth_user.trocar_senha and request.url.path not in _ROTAS_DURANTE_TROCA:
        return Response(status_code=403, content='{"detail":"Troque a senha provisoria para continuar."}',
                        media_type="application/json")

    auth_user = await run_in_threadpool(_com_perfil, auth_user)
    aba = _aba_da_rota(request.url.path)
    if aba and auth_user.role != "admin" and aba not in auth_user.abas:
        return Response(status_code=403, content='{"detail":"Seu perfil nao tem acesso a esta aba."}',
                        media_type="application/json")

    request.state.auth_user = auth_user
    return await call_next(request)


@app.middleware("http")
async def cabecalhos_seguranca(request: Request, call_next: Any) -> Response:
    # Registrado depois do de autenticacao = roda por fora dele: vale tambem para 401/403 e para o frontend.
    response = await call_next(request)
    for nome, valor in _CABECALHOS_SEGURANCA.items():
        response.headers.setdefault(nome, valor)
    return response


def get_current_user(request: Request) -> AuthUser:
    user = getattr(request.state, "auth_user", None)
    if user is None:
        raise HTTPException(status_code=401, detail="Nao autenticado")
    return user


def get_admin_user(current_user: AuthUser = Depends(get_current_user)) -> AuthUser:
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Apenas administradores podem executar esta acao")
    return current_user


def get_calendar_editor(current_user: AuthUser = Depends(get_current_user)) -> AuthUser:
    """Admin ou perfil com "pode editar o calendario"."""
    if not current_user.edita_calendario:
        raise HTTPException(status_code=403, detail="Seu perfil nao pode editar o calendario")
    return current_user


class _ImmutableStaticFiles(StaticFiles):
    """Nome do arquivo muda a cada build (hash do Vite, ex:
    index-BR8uX5Uj.js) - dá pra cachear por muito tempo sem risco de servir
    conteúdo desatualizado (um novo build gera um nome novo). Complementa o
    Cache-Control: no-cache do index.html em `_serve_index_html`: o HTML
    nunca fica em cache (sempre revalida), os assets hasheados ficam."""

    def file_response(self, *args: Any, **kwargs: Any) -> Response:
        response = super().file_response(*args, **kwargs)
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


# Assets gerados pelo Vite (build React)
app.mount(
    "/assets",
    _ImmutableStaticFiles(directory=str(FRONTEND_DIST_DIR / "assets"), check_dir=False),
    name="assets",
)

GA4_PROPERTY_ID = os.getenv("GA4_PROPERTY_ID", "").strip()


def normalize_text(text: str | None) -> str:
    """Normaliza texto para comparacao tolerante a acentos e caixa."""
    if not text:
        return ""
    normalized = unicodedata.normalize("NFKD", text)
    ascii_only = normalized.encode("ascii", "ignore").decode("ascii")
    return ascii_only.strip().lower()


def get_channel_color(channel: str) -> str:
    channel_norm = normalize_text(channel)
    if "email" in channel_norm:
        return "#0071E3"
    if "whats" in channel_norm:
        return "#25D366"
    if "sms" in channel_norm:
        return "#FF9F0A"
    if "rcs" in channel_norm:
        return "#7C3AED"
    return "#8E8E93"


def evento_fullcalendar(ev: dict[str, Any]) -> dict[str, Any]:
    """Converte um evento do calendario (BigQuery) para o formato do FullCalendar."""
    canal, direcionamento = ev["canal"], ev["direcionamento"]
    color = get_channel_color(canal)
    title_parts = [part for part in [canal, direcionamento] if part]
    return {
        "id": ev["id"],
        "title": " - ".join(title_parts) if title_parts else (ev["campanha"] or "Campanha sem titulo"),
        "start": ev["data"],
        "allDay": True,
        "backgroundColor": color,
        "borderColor": color,
        "extendedProps": {
            "canal": canal,
            "direcionamento": direcionamento,
            "status": ev["status"],
            "titulo_original": ev["campanha"],
            "produto": ev["produto"],
            "observacao": ev["observacao"],
            "horario": ev["horario"],
            "publico": ev["publico"],
            "emarsys": ev["emarsys"],
            "omni": ev.get("omni", "") == "sim",
            "data_original": "/".join(reversed(ev["data"].split("-"))),
            "_row": ev["id"],
        },
    }


def _serve_index_html(index_file: Path) -> FileResponse:
    """index.html referencia os arquivos hasheados do build (ex:
    index-BR8uX5Uj.js) - se o navegador guardar essa pagina em cache sem
    revalidar, ele fica preso na versao antiga do JS mesmo depois de um
    deploy novo (bug real: usuario fechou/abriu o navegador, logou, e o
    botao de uma feature nova so apareceu depois de dar refresh manual -
    FileResponse nao seta Cache-Control, e o navegador usa heuristica
    propria pra decidir se reaproveita a copia antiga sem perguntar pro
    servidor). Cache-Control: no-cache forca revalidacao (If-None-Match/
    If-Modified-Since) a cada carregamento - ainda pode devolver 304 (sem
    reenviar o HTML), so nunca serve uma copia desatualizada sem checar."""
    return FileResponse(str(index_file), headers={"Cache-Control": "no-cache"})


def serve_frontend_file(path: str) -> FileResponse:
    """Serve um arquivo do build React; fallback para index.html (SPA)."""
    index_file = FRONTEND_DIST_DIR / "index.html"
    if not index_file.exists():
        raise HTTPException(
            status_code=500,
            detail=(
                "Frontend nao encontrado (frontend/dist/index.html ausente). "
                "No deploy da Render, configure o build para executar "
                "'cd frontend && npm install && npm run build'."
            ),
        )

    target = (FRONTEND_DIST_DIR / path).resolve()

    # Bloqueia path traversal para fora da pasta dist
    if FRONTEND_DIST_DIR.resolve() not in target.parents and target != FRONTEND_DIST_DIR.resolve():
        return _serve_index_html(index_file)

    if target == index_file.resolve():
        return _serve_index_html(index_file)

    if target.is_file():
        return FileResponse(str(target))

    return _serve_index_html(index_file)



usuarios.iniciar()


def _me(user: AuthUser) -> dict[str, Any]:
    user = _com_perfil(user)
    return {
        "username": user.username,
        "role": user.role,
        "nome": user.nome or user.username,
        "perfil_nome": user.perfil_nome,
        "abas": user.abas,
        "edita_calendario": user.edita_calendario,
        "trocar_senha": user.trocar_senha,
        "login_individual": user.origem == "banco",
        "metodo": user.metodo,
    }


@app.post("/api/login")
def login(payload: LoginPayload, request: Request) -> dict[str, Any]:
    chave = usuarios.resolver_login(payload.username)
    if usuarios.bloqueado(chave):
        raise HTTPException(status_code=429, detail="Muitas tentativas. Aguarde 10 minutos e tente de novo.")
    user = authenticate_user(chave, payload.password)
    if user is None:
        usuarios.registra_erro(chave)
        raise HTTPException(status_code=401, detail="Usuario ou senha incorretos.")
    usuarios.limpa_erros(chave)
    if user.origem == "banco":
        token = usuarios.criar_sessao(user.username, "banco")
    else:
        token = usuarios.criar_sessao(user.username, "fixo", user.role)
    return {"token": token, **_me(user)}


@app.post("/api/login/iniciar")
def login_iniciar(payload: LoginInicioPayload) -> dict[str, Any]:
    """1o passo do login: diz se a pessoa entra com senha ou com codigo no Teams (e ja manda o codigo).

    Login inexistente responde "teams" como se tivesse enviado, para nao revelar quem existe.
    """
    chave = usuarios.resolver_login(payload.username)
    if usuarios.bloqueado(chave):
        raise HTTPException(status_code=429, detail="Muitas tentativas. Aguarde 10 minutos e tente de novo.")
    if _is_fixed_username(chave):
        return {"metodo": "senha"}
    row = usuarios.buscar(chave)
    if row is not None and row["ativo"] and row["metodo"] == "senha":
        return {"metodo": "senha"}
    if not usuarios.teams_configurado():
        raise HTTPException(status_code=503, detail="Login por codigo no Teams ainda nao configurado. Fale com o admin.")
    usuarios.pedir_codigo(chave)
    return {"metodo": "teams", "minutos": usuarios.CODIGO_MINUTOS}


@app.post("/api/login/codigo")
def login_codigo(payload: LoginCodigoPayload) -> dict[str, Any]:
    chave = usuarios.resolver_login(payload.username)
    if usuarios.bloqueado(chave):
        raise HTTPException(status_code=429, detail="Muitas tentativas. Aguarde 10 minutos e tente de novo.")
    if not usuarios.conferir_codigo(chave, payload.codigo):
        usuarios.registra_erro(chave)
        raise HTTPException(status_code=401, detail="Codigo incorreto ou vencido. Peca um novo codigo.")
    row = usuarios.buscar(chave)
    if row is None or not row["ativo"] or row["metodo"] != "teams":
        raise HTTPException(status_code=401, detail="Codigo incorreto ou vencido. Peca um novo codigo.")
    usuarios.limpa_erros(chave)
    user = _user_from_row(row)
    return {"token": usuarios.criar_sessao(user.username, "banco"), **_me(user)}


@app.post("/api/logout")
def logout(request: Request) -> dict[str, bool]:
    header = request.headers.get("Authorization") or ""
    if header.startswith("Bearer "):
        usuarios.encerrar_sessao(header[7:].strip())
    return {"ok": True}


@app.get("/api/me")
def get_me(current_user: AuthUser = Depends(get_current_user)) -> dict[str, Any]:
    return _me(current_user)


@app.get("/api/auth-config")
def get_auth_config(current_user: AuthUser = Depends(get_current_user)) -> dict[str, Any]:
    return {
        "auth_mode": "single" if is_single_auth_mode() else "multi",
        # A gestao de usuarios agora fica na aba Adm ("Usuarios"); a tela antiga em Campanhas saiu.
        "user_management_enabled": False,
        "current_user": {"username": current_user.username, "role": current_user.role,
                         "edita_calendario": current_user.edita_calendario},
    }


@app.patch("/api/me/password")
def update_my_password(
    payload: UpdatePasswordPayload, request: Request, current_user: AuthUser = Depends(get_current_user)
) -> dict[str, str]:
    if current_user.origem != "banco":
        raise HTTPException(status_code=400, detail="Login compartilhado: a senha e trocada no Render, nao aqui.")
    if current_user.metodo != "senha":
        raise HTTPException(status_code=400, detail="Seu login e por codigo no Teams; nao ha senha para trocar.")
    row = usuarios.autenticar(current_user.username, payload.current_password)
    if row is None:
        raise HTTPException(status_code=400, detail="Senha atual incorreta.")
    nova = payload.new_password
    erro = usuarios.valida_senha_nova(nova)
    if erro:
        raise HTTPException(status_code=422, detail=erro)
    if nova == payload.current_password:
        raise HTTPException(status_code=400, detail="A nova senha deve ser diferente da atual.")
    header = request.headers.get("Authorization") or ""
    usuarios.trocar_senha(current_user.username, nova, header[7:].strip() if header.startswith("Bearer ") else None)
    return {"username": current_user.username}


class EventWrite(BaseModel):
    data: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$", description="Data no formato YYYY-MM-DD")
    campanha: str = Field(default="")
    canal: str = Field(default="")
    direcionamento: str = Field(default="")
    status: str = Field(default="")
    produto: str = Field(default="")
    observacao: str = Field(default="")
    horario: str = Field(default="")
    publico: str = Field(default="")
    emarsys: str = Field(default="", description="Nome ou ID da campanha na Emarsys")
    omni: bool = Field(default=False, description="Campanha disparada pela Omnichat (resultado vem dos envios da Omni)")

    def gravar(self) -> dict[str, Any]:
        """Formato da tabela do calendário (colunas de texto)."""
        return {**self.model_dump(), "omni": "sim" if self.omni else ""}


def _calendario_erro(exc: Exception) -> HTTPException:
    if isinstance(exc, calendario.EventoNaoEncontrado):
        return HTTPException(status_code=404, detail=str(exc))
    return HTTPException(status_code=502, detail=f"Falha no calendario (BigQuery): {str(exc)[:300]}")


@app.get("/api/events")
def get_events() -> dict[str, Any]:
    try:
        events = [evento_fullcalendar(e) for e in calendario.listar()]
    except Exception as exc:
        raise _calendario_erro(exc) from exc
    return {"events": events, "total": len(events), "source": "bigquery"}


@app.post("/api/events")
def create_event(ev: EventWrite, user: AuthUser = Depends(get_calendar_editor)) -> dict[str, Any]:
    try:
        (novo_id,) = calendario.incluir([ev.gravar()], user.username)
    except Exception as exc:
        raise _calendario_erro(exc) from exc
    return {"ok": True, "row": novo_id}


@app.put("/api/events/{event_id}")
def update_event(event_id: str, ev: EventWrite, user: AuthUser = Depends(get_calendar_editor)) -> dict[str, Any]:
    try:
        calendario.atualizar(event_id, ev.gravar(), user.username)
    except Exception as exc:
        raise _calendario_erro(exc) from exc
    return {"ok": True, "row": event_id}


@app.post("/api/events/importar/previa")
async def importar_eventos_previa(
    request: Request,
    arquivo: str = Query("planejamento.csv", max_length=200),
    ano: int | None = Query(default=None, ge=2020, le=2100),
    _editor: AuthUser = Depends(get_calendar_editor),
) -> dict[str, Any]:
    """Le a planilha de planejamento e devolve os eventos, marcando os que ja estao no calendario."""
    from starlette.concurrency import run_in_threadpool

    from backend.services import importar_calendario as imp

    conteudo = await request.body()
    if len(conteudo) > 10 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Arquivo maior que 10 MB")
    try:
        lido = imp.ler_planejamento(conteudo, arquivo, ano)
    except imp.PlanilhaInvalida as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    try:
        atuais = await run_in_threadpool(calendario.listar)
    except Exception as exc:
        raise _calendario_erro(exc) from exc
    existentes = {imp.chave_evento(e["data"], e["canal"], e["campanha"]) for e in atuais}
    for e in lido["eventos"]:
        e["ja_existe"] = imp.chave_evento(e["data"], e["canal"], e["campanha"]) in existentes
    return {"arquivo": arquivo, **lido}


class EventImport(BaseModel):
    eventos: list[EventWrite] = Field(..., max_length=1000)


@app.post("/api/events/importar")
def importar_eventos(dados: EventImport, user: AuthUser = Depends(get_calendar_editor)) -> dict[str, Any]:
    if not dados.eventos:
        raise HTTPException(status_code=400, detail="Nenhum evento para importar")
    try:
        ids = calendario.incluir([ev.gravar() for ev in dados.eventos], user.username, origem="importacao")
    except Exception as exc:
        raise _calendario_erro(exc) from exc
    return {"ok": True, "gravados": len(ids)}


@app.delete("/api/events/{event_id}")
def delete_event(event_id: str, _editor: AuthUser = Depends(get_calendar_editor)) -> dict[str, Any]:
    try:
        calendario.excluir(event_id)
    except Exception as exc:
        raise _calendario_erro(exc) from exc
    return {"ok": True, "row": event_id}


@app.get("/api/ga4/test")
def ga4_test(property_id: str | None = Query(default=None)) -> dict[str, int]:
    property_id = (property_id or "").strip() or GA4_PROPERTY_ID
    if not property_id:
        raise HTTPException(status_code=500, detail="Variavel GA4_PROPERTY_ID nao configurada")

    try:
        return get_sessions_yesterday(property_id)
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Falha ao consultar Google Analytics Data API") from exc


@app.get("/api/ga4/crm/monthly")
def ga4_crm_monthly(
    year: int = Query(..., ge=2000, le=2100),
    month: int = Query(..., ge=1, le=12),
    start: str | None = Query(default=None),
    end: str | None = Query(default=None),
    property_id: str | None = Query(default=None),
) -> dict[str, Any]:
    effective_property_id = (property_id or "").strip() or GA4_PROPERTY_ID
    if not effective_property_id:
        raise HTTPException(status_code=500, detail="Variavel GA4_PROPERTY_ID nao configurada")

    try:
        # Com start/end usa o periodo escolhido na tela (antes so o mes da data inicial).
        if start and end:
            return get_crm_period_report(effective_property_id, start, end)
        return get_crm_monthly_report(effective_property_id, year, month)
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Falha ao consultar Google Analytics Data API") from exc


@app.get("/api/ga4/crm/range")
def ga4_crm_range(
    start: str = Query(..., pattern=r"^\d{4}-\d{2}-\d{2}$"),
    end: str = Query(..., pattern=r"^\d{4}-\d{2}-\d{2}$"),
    property_id: str | None = Query(default=None),
) -> dict[str, Any]:
    effective_property_id = (property_id or "").strip() or GA4_PROPERTY_ID
    if not effective_property_id:
        raise HTTPException(status_code=500, detail="Variavel GA4_PROPERTY_ID nao configurada")
    try:
        return get_crm_range_report(effective_property_id, start, end)
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Falha ao consultar Google Analytics Data API") from exc


@app.get("/api/ga4/crm-assists")
def ga4_crm_assists(
    start: str = Query(..., pattern=r"^\d{4}-\d{2}-\d{2}$"),
    end: str = Query(..., pattern=r"^\d{4}-\d{2}-\d{2}$"),
    property_id: str | None = Query(default=None),
) -> dict[str, int | float]:
    effective_property_id = (property_id or "").strip() or GA4_PROPERTY_ID
    if not effective_property_id:
        raise HTTPException(status_code=500, detail="Variavel GA4_PROPERTY_ID nao configurada")

    try:
        return get_crm_assisted_conversions(effective_property_id, start, end)
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Falha ao consultar Google Analytics Data API") from exc


@app.get("/api/ga4/crm-ltv")
def ga4_crm_ltv(
    start: str = Query(..., pattern=r"^\d{4}-\d{2}-\d{2}$"),
    end: str = Query(..., pattern=r"^\d{4}-\d{2}-\d{2}$"),
    property_id: str | None = Query(default=None),
) -> dict[str, int | float]:
    effective_property_id = (property_id or "").strip() or GA4_PROPERTY_ID
    if not effective_property_id:
        raise HTTPException(status_code=500, detail="Variavel GA4_PROPERTY_ID nao configurada")

    try:
        return get_crm_ltv(effective_property_id, start, end)
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Falha ao consultar Google Analytics Data API") from exc


@app.get("/api/ga4/abandoned-cart-coupons")
def ga4_abandoned_cart_coupons(
    start: str = Query(..., pattern=r"^\d{4}-\d{2}-\d{2}$"),
    end: str = Query(..., pattern=r"^\d{4}-\d{2}-\d{2}$"),
    property_id: str | None = Query(default=None),
    crm_scope: Literal["all", "only_crm", "non_crm"] = Query(default="all"),
) -> dict[str, Any]:
    effective_property_id = (property_id or "").strip() or GA4_PROPERTY_ID
    if not effective_property_id:
        raise HTTPException(status_code=500, detail="Variavel GA4_PROPERTY_ID nao configurada")

    try:
        return get_abandoned_cart_coupon_orders(effective_property_id, start, end, crm_scope)
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Falha ao consultar Google Analytics Data API") from exc


@app.get("/api/ga4/coupon-orders")
def ga4_coupon_orders(
    start: str = Query(..., pattern=r"^\d{4}-\d{2}-\d{2}$"),
    end: str = Query(..., pattern=r"^\d{4}-\d{2}-\d{2}$"),
    coupon: list[str] = Query(...),
    property_id: str | None = Query(default=None),
    crm_scope: Literal["all", "only_crm", "non_crm"] = Query(default="all"),
    match_type: Literal["exact", "prefix"] = Query(default="exact"),
) -> dict[str, Any]:
    effective_property_id = (property_id or "").strip() or GA4_PROPERTY_ID
    if not effective_property_id:
        raise HTTPException(status_code=500, detail="Variavel GA4_PROPERTY_ID nao configurada")

    try:
        return get_coupon_orders(effective_property_id, start, end, coupon, crm_scope, match_type)
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Falha ao consultar Google Analytics Data API") from exc


@app.get("/api/ga4/acoes-cupom")
def ga4_acoes_cupom(
    start: str = Query(..., pattern=r"^\d{4}-\d{2}-\d{2}$"),
    end: str = Query(..., pattern=r"^\d{4}-\d{2}-\d{2}$"),
    property_id: str | None = Query(default=None),
) -> dict[str, Any]:
    effective_property_id = (property_id or "").strip() or GA4_PROPERTY_ID
    if not effective_property_id:
        raise HTTPException(status_code=500, detail="Variavel GA4_PROPERTY_ID nao configurada")
    try:
        return get_coupon_actions(effective_property_id, start, end)
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Falha ao consultar Google Analytics Data API") from exc


@app.get("/api/ga4/regras")
def ga4_regras_ler(_: AuthUser = Depends(get_current_user)) -> dict[str, Any]:
    from backend.services import ga4_regras
    return {**ga4_regras.carregar(), "ultima_alteracao": ga4_regras.metadados(), "padrao": ga4_regras.PADRAO}


@app.put("/api/ga4/regras")
def ga4_regras_salvar(dados: dict[str, Any] = Body(...), admin: AuthUser = Depends(get_admin_user)) -> dict[str, Any]:
    from backend.services import ga4_regras
    try:
        regras = ga4_regras.salvar(dados, admin.username)
    except ga4_regras.RegrasInvalidas as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Falha ao gravar regras: {exc}") from exc
    return {**regras, "ultima_alteracao": ga4_regras.metadados()}


@app.get("/api/ga4/automation-revenue-by-campaign")
def ga4_automation_revenue_by_campaign(
    start: str = Query(..., pattern=r"^\d{4}-\d{2}-\d{2}$"),
    end: str = Query(..., pattern=r"^\d{4}-\d{2}-\d{2}$"),
    campaign_regex: str = Query(default=r"(?i).*anivers.*"),
    property_id: str | None = Query(default=None),
) -> dict[str, Any]:
    effective_property_id = (property_id or "").strip() or GA4_PROPERTY_ID
    if not effective_property_id:
        raise HTTPException(status_code=500, detail="Variavel GA4_PROPERTY_ID nao configurada")

    try:
        return get_automation_revenue_by_campaign(effective_property_id, start, end, campaign_regex)
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Falha ao consultar Google Analytics Data API") from exc


@app.get("/api/ga4/vendas-npi")
def ga4_vendas_npi(
    start: str = Query(..., pattern=r"^\d{4}-\d{2}-\d{2}$"),
    end: str = Query(..., pattern=r"^\d{4}-\d{2}-\d{2}$"),
    property_id: str | None = Query(default=None),
) -> dict[str, Any]:
    """Vendas (GA4, dimensao itemId) dos SKUs do lancamento NPI iPhone 18 -
    ver backend/vendas_npi_skus.py."""
    effective_property_id = (property_id or "").strip() or GA4_PROPERTY_ID
    if not effective_property_id:
        raise HTTPException(status_code=500, detail="Variavel GA4_PROPERTY_ID nao configurada")

    try:
        resultado = get_item_sales(effective_property_id, start, end, list(VENDAS_NPI_SKUS.keys()))
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Falha ao consultar Google Analytics Data API") from exc

    encontrados = {item["sku"] for item in resultado["items"]}
    for item in resultado["items"]:
        item["descricao"] = VENDAS_NPI_SKUS.get(item["sku"], item.get("item_name") or "")
    for sku, descricao in VENDAS_NPI_SKUS.items():
        if sku not in encontrados:
            resultado["items"].append({"sku": sku, "item_name": "", "descricao": descricao, "qtd": 0, "revenue": 0.0})
    resultado["items"].sort(key=lambda x: -x["qtd"])
    return resultado


@app.get("/api/ga4/crm-funnel")
def ga4_crm_funnel(
    year: int | None = Query(default=None, ge=2000, le=2100),
    month: int | None = Query(default=None, ge=1, le=12),
    start: str | None = Query(default=None),
    end: str | None = Query(default=None),
) -> dict[str, Any]:
    effective_property_id = GA4_PROPERTY_ID
    if not effective_property_id:
        raise HTTPException(status_code=500, detail="Variavel GA4_PROPERTY_ID nao configurada")

    target_year = year if year is not None else date.today().year
    target_month = month if month is not None else date.today().month

    try:
        return get_crm_funnel(effective_property_id, target_year, target_month, start, end)
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Falha ao consultar Google Analytics Data API") from exc


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}



@app.get("/")
def home() -> FileResponse:
    return serve_frontend_file("index.html")


@app.get("/{full_path:path}")
def frontend_routes(full_path: str) -> FileResponse:
    if full_path.startswith("api/") or full_path == "api" or full_path == "health":
        raise HTTPException(status_code=404, detail="Not found")
    return serve_frontend_file(full_path)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("backend.server:app", host="127.0.0.1", port=8000, reload=True)
