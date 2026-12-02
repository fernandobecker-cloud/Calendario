"""Backend FastAPI para o CRM Campaign Planner."""

from __future__ import annotations

import hashlib
import os
import re
import secrets
import sqlite3
import unicodedata
from base64 import b64decode
from datetime import date
from pathlib import Path
from typing import Any, Literal

import pandas as pd
from dateutil import parser
from fastapi import Body, Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend.event_sources import (
    append_calendar_row,
    delete_calendar_row,
    get_sheet_headers,
    load_google_sheet,
    update_calendar_row,
)
from backend.ga4_client import (
    get_crm_assisted_conversions,
    get_abandoned_cart_coupon_orders,
    get_automation_revenue_by_campaign,
    get_coupon_actions,
    get_coupon_orders,
    get_crm_ltv,
    get_crm_monthly_report,
    get_crm_range_report,
    get_item_sales,
    get_session_duration,
    get_sessions_yesterday,
)
from backend.vendas_npi_skus import VENDAS_NPI_SKUS
from backend.ga4_funnel import get_crm_funnel
from backend.routers.projects import router as projects_router
from backend.routes.open_data import router as open_data_router
from backend.routes.emarsys_segments import router as emarsys_segments_router
from backend.routes.npi_resultados import router as npi_resultados_router
from backend.routes.carga_vendas import router as carga_vendas_router
from backend.routes.relatorio_apple import router as relatorio_apple_router
from backend.routes.agente_catalogo import router as agente_catalogo_router
from backend.routes.filas_publico import router as filas_publico_router

BASE_DIR = Path(__file__).resolve().parent
ROOT_DIR = BASE_DIR.parent
FRONTEND_DIR = ROOT_DIR / "frontend"
FRONTEND_DIST_DIR = FRONTEND_DIR / "dist"
AUTH_DB_PATH = ROOT_DIR / "auth_users.db"

AUTH_USERNAME = os.getenv("AUTH_USERNAME", "").strip()
AUTH_PASSWORD = os.getenv("AUTH_PASSWORD", "").strip()
AUTH_USERNAME_2 = os.getenv("AUTH_USERNAME_2", "").strip()
AUTH_PASSWORD_2 = os.getenv("AUTH_PASSWORD_2", "").strip()
# Terceiro login fixo via env var, role "comercial" — visibilidade de abas é restrita
# no frontend (AppRouter.jsx) a Resultado Geral + Captação de Leads, hardcoded por role,
# no mesmo padrão já usado para "auditoria" (restrito por username).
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
app.include_router(relatorio_apple_router)
app.include_router(agente_catalogo_router)
app.include_router(filas_publico_router)


@app.on_event("startup")
def _iniciar_alertas_das_filas() -> None:
    # Alertas de fila alta no Teams (ficam parados enquanto estiverem desligados na aba Filas).
    from backend.services import filas_alertas
    filas_alertas.iniciar()


def is_single_auth_mode() -> bool:
    return AUTH_MODE in {"single", "simple"}


def has_dual_env_auth() -> bool:
    """Dois usuarios configurados via variaveis de ambiente (sem SQLite)."""
    return bool(AUTH_USERNAME and AUTH_PASSWORD and AUTH_USERNAME_2 and AUTH_PASSWORD_2)


class UserCreatePayload(BaseModel):
    username: str = Field(min_length=3, max_length=64)
    password: str = Field(min_length=PASSWORD_MIN_LENGTH, max_length=128)
    role: Literal["admin", "user"] = "user"


class UpdateRolePayload(BaseModel):
    role: Literal["admin", "user"]


class UpdatePasswordPayload(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=PASSWORD_MIN_LENGTH, max_length=128)


class AuthUser(BaseModel):
    username: str
    role: Literal["admin", "user", "comercial", "sac"]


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


def get_db_connection() -> sqlite3.Connection:
    conn = sqlite3.connect(AUTH_DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def normalize_username(username: str) -> str:
    normalized = username.strip().lower()
    if not normalized:
        raise ValueError("Usuario vazio")
    if not USERNAME_PATTERN.fullmatch(normalized):
        raise ValueError("Use apenas letras, numeros, ponto, underline e hifen")
    return normalized


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    iterations = 150_000
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
    return f"pbkdf2_sha256${iterations}${salt.hex()}${digest.hex()}"


def verify_password(password: str, password_hash: str) -> bool:
    try:
        algorithm, iterations_raw, salt_hex, digest_hex = password_hash.split("$", maxsplit=3)
    except ValueError:
        return False

    if algorithm != "pbkdf2_sha256":
        return False

    try:
        iterations = int(iterations_raw)
        salt = bytes.fromhex(salt_hex)
        expected_digest = bytes.fromhex(digest_hex)
    except ValueError:
        return False

    candidate = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
    return secrets.compare_digest(candidate, expected_digest)


def init_user_store() -> None:
    with get_db_connection() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                username TEXT PRIMARY KEY,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        conn.commit()


def get_user(username: str) -> sqlite3.Row | None:
    with get_db_connection() as conn:
        return conn.execute(
            "SELECT username, password_hash, role, created_at FROM users WHERE username = ?",
            (username,),
        ).fetchone()


def user_count() -> int:
    with get_db_connection() as conn:
        row = conn.execute("SELECT COUNT(*) AS total FROM users").fetchone()
    return int(row["total"]) if row else 0


def admin_count() -> int:
    with get_db_connection() as conn:
        row = conn.execute("SELECT COUNT(*) AS total FROM users WHERE role = 'admin'").fetchone()
    return int(row["total"]) if row else 0


def create_user_record(username: str, password: str, role: Literal["admin", "user"]) -> None:
    password_hash = hash_password(password)
    with get_db_connection() as conn:
        conn.execute(
            "INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)",
            (username, password_hash, role),
        )
        conn.commit()


def update_user_password(username: str, new_password: str) -> None:
    new_password_hash = hash_password(new_password)
    with get_db_connection() as conn:
        conn.execute(
            "UPDATE users SET password_hash = ? WHERE username = ?",
            (new_password_hash, username),
        )
        conn.commit()


def update_user_role(username: str, role: Literal["admin", "user"]) -> None:
    with get_db_connection() as conn:
        conn.execute(
            "UPDATE users SET role = ? WHERE username = ?",
            (role, username),
        )
        conn.commit()


def ensure_bootstrap_admin() -> None:
    """Cria admin inicial pelo .env/Render quando ainda nao ha usuarios."""
    if is_single_auth_mode():
        return
    if user_count() > 0:
        return
    if not AUTH_USERNAME or not AUTH_PASSWORD:
        return

    try:
        username = normalize_username(AUTH_USERNAME)
    except ValueError:
        return

    if len(AUTH_PASSWORD) < PASSWORD_MIN_LENGTH:
        return

    create_user_record(username, AUTH_PASSWORD, "admin")


def is_auth_enabled() -> bool:
    """Em single usa credencial fixa; em multi usa usuarios cadastrados."""
    if is_single_auth_mode():
        return bool(AUTH_USERNAME and AUTH_PASSWORD)
    if has_dual_env_auth():
        return True
    return user_count() > 0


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


def authenticate_user(username_raw: str, password: str) -> AuthUser | None:
    if has_dual_env_auth():
        try:
            username = normalize_username(username_raw)
        except ValueError:
            return None

        try:
            expected_admin = normalize_username(AUTH_USERNAME_2)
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

        try:
            expected_viewer = normalize_username(AUTH_USERNAME)
        except ValueError:
            return None

        if secrets.compare_digest(username, expected_viewer) and secrets.compare_digest(password, AUTH_PASSWORD):
            return AuthUser(username=expected_viewer, role="user")

        return None

    if is_single_auth_mode():
        try:
            username = normalize_username(username_raw)
            expected_username = normalize_username(AUTH_USERNAME)
        except ValueError:
            return None

        if not secrets.compare_digest(username, expected_username):
            return None
        if not secrets.compare_digest(password, AUTH_PASSWORD):
            return None

        return AuthUser(username=expected_username, role="admin")

    try:
        username = normalize_username(username_raw)
    except ValueError:
        return None

    user = get_user(username)
    if not user:
        return None

    if not verify_password(password, user["password_hash"]):
        return None

    return AuthUser(username=user["username"], role=user["role"])


def unauthorized_response() -> Response:
    return Response(
        status_code=401,
        content="Unauthorized",
        headers={"WWW-Authenticate": 'Basic realm="CRM Campaign Planner"'},
    )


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

    if not is_auth_enabled():
        return await call_next(request)

    credentials = parse_basic_credentials(request.headers.get("Authorization"))
    if not credentials:
        return unauthorized_response()

    username, password = credentials
    auth_user = authenticate_user(username, password)
    if not auth_user:
        return unauthorized_response()

    request.state.auth_user = auth_user
    return await call_next(request)


def get_current_user(request: Request) -> AuthUser:
    user = getattr(request.state, "auth_user", None)
    if user is None:
        raise HTTPException(status_code=401, detail="Nao autenticado")
    return user


def get_admin_user(current_user: AuthUser = Depends(get_current_user)) -> AuthUser:
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Apenas administradores podem executar esta acao")
    return current_user


def ensure_multi_user_mode() -> None:
    if is_single_auth_mode():
        raise HTTPException(
            status_code=404,
            detail="Gestao de usuarios desabilitada no modo de login unico",
        )


if not is_single_auth_mode() and not has_dual_env_auth():
    init_user_store()
    ensure_bootstrap_admin()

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


def find_column(headers: list[str] | None, aliases: list[str]) -> str | None:
    """Encontra a primeira coluna compativel com algum alias."""
    if not headers:
        return None

    normalized_headers = {normalize_text(header): header for header in headers if header}
    for alias in aliases:
        alias_norm = normalize_text(alias)
        for normalized_header, original_header in normalized_headers.items():
            if alias_norm in normalized_header:
                return original_header
    return None


def get_channel_color(channel: str) -> str:
    channel_norm = normalize_text(channel)
    if "email" in channel_norm:
        return "#0071E3"
    if "whats" in channel_norm:
        return "#25D366"
    if "sms" in channel_norm:
        return "#FF9F0A"
    return "#8E8E93"


def fetch_and_parse_csv_from_dataframe(dataframe: pd.DataFrame) -> list[dict[str, Any]]:
    """Converte um DataFrame de campanhas para eventos FullCalendar."""
    headers = dataframe.columns.tolist()

    col_data = find_column(headers, ["data"])
    col_campanha = find_column(headers, ["campanha", "assunto", "titulo", "title"])
    col_canal = find_column(headers, ["canal", "channel"])
    col_direcionamento = find_column(headers, ["direcionamento", "direcion", "target", "segmento"])
    col_status = find_column(headers, ["status", "situacao", "situação"])
    col_produto = find_column(headers, ["produto", "product"])
    col_observacao = find_column(headers, ["observacao", "obs", "observation"])

    missing_required: list[str] = []
    if not col_data:
        missing_required.append("DATA")

    if missing_required:
        missing_text = ", ".join(missing_required)
        raise HTTPException(
            status_code=500,
            detail=f"Colunas obrigatorias ausentes no CSV: {missing_text}",
        )

    events: list[dict[str, Any]] = []

    for idx, row in enumerate(dataframe.to_dict(orient="records")):
        sheet_row = idx + 2  # row 1 = headers; data starts at row 2
        date_str = (row.get(col_data) or "").strip()
        campaign = (row.get(col_campanha) or "").strip()
        channel = (row.get(col_canal) or "").strip() if col_canal else ""
        direcionamento = (row.get(col_direcionamento) or "").strip() if col_direcionamento else ""
        status = (row.get(col_status) or "").strip() if col_status else ""

        if not date_str:
            continue

        try:
            parsed_date = parser.parse(date_str, dayfirst=True)
        except Exception:
            continue

        product = (row.get(col_produto) or "").strip() if col_produto else ""
        observation = (row.get(col_observacao) or "").strip() if col_observacao else ""
        color = get_channel_color(channel)
        title_parts = [part for part in [channel, direcionamento] if part]
        display_title = " - ".join(title_parts) if title_parts else (campaign or "Campanha sem titulo")

        events.append(
            {
                "id": f"{parsed_date.strftime('%Y-%m-%d')}_{display_title}",
                "title": display_title,
                "start": parsed_date.strftime("%Y-%m-%d"),
                "allDay": True,
                "backgroundColor": color,
                "borderColor": color,
                "extendedProps": {
                    "canal": channel,
                    "direcionamento": direcionamento,
                    "status": status,
                    "titulo_original": campaign,
                    "produto": product,
                    "observacao": observation,
                    "data_original": date_str,
                    "_row": sheet_row,
                },
            }
        )

    return events


def fetch_and_parse_csv() -> list[dict[str, Any]]:
    """Le a planilha do Google Sheets e converte para eventos FullCalendar."""
    dataframe = load_google_sheet()
    if dataframe.empty:
        return []
    return fetch_and_parse_csv_from_dataframe(dataframe)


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


@app.get("/api/me")
def get_me(current_user: AuthUser = Depends(get_current_user)) -> dict[str, str]:
    return {"username": current_user.username, "role": current_user.role}


@app.get("/api/auth-config")
def get_auth_config(current_user: AuthUser = Depends(get_current_user)) -> dict[str, Any]:
    return {
        "auth_mode": "single" if is_single_auth_mode() else "multi",
        "user_management_enabled": not is_single_auth_mode(),
        "current_user": {"username": current_user.username, "role": current_user.role},
    }


_VIEWER_TABS_KEYS = ["resultado-geral", "campanhas", "projetos", "auditoria"]
_viewer_tabs: dict[str, bool] = {tab: True for tab in _VIEWER_TABS_KEYS}


@app.get("/api/config/viewer-tabs")
def get_viewer_tabs(_: AuthUser = Depends(get_current_user)) -> dict[str, bool]:
    return dict(_viewer_tabs)


@app.put("/api/config/viewer-tabs")
def update_viewer_tabs(
    tabs: dict[str, bool] = Body(...),
    _: AuthUser = Depends(get_admin_user),
) -> dict[str, bool]:
    for key in _VIEWER_TABS_KEYS:
        if key in tabs:
            _viewer_tabs[key] = bool(tabs[key])
    return dict(_viewer_tabs)


@app.patch("/api/me/password")
def update_my_password(
    payload: UpdatePasswordPayload, current_user: AuthUser = Depends(get_current_user)
) -> dict[str, str]:
    if is_single_auth_mode():
        raise HTTPException(
            status_code=400,
            detail="Troca de senha via app desabilitada no modo de login unico",
        )

    user = get_user(current_user.username)
    if not user:
        raise HTTPException(status_code=404, detail="Usuario nao encontrado")

    if not verify_password(payload.current_password, user["password_hash"]):
        raise HTTPException(status_code=400, detail="Senha atual incorreta")

    new_password = payload.new_password.strip()
    if len(new_password) < PASSWORD_MIN_LENGTH:
        raise HTTPException(status_code=422, detail=f"Senha deve ter ao menos {PASSWORD_MIN_LENGTH} caracteres")

    if verify_password(new_password, user["password_hash"]):
        raise HTTPException(status_code=400, detail="A nova senha deve ser diferente da senha atual")

    update_user_password(current_user.username, new_password)
    return {"username": current_user.username}


@app.get("/api/users")
def list_users(_: AuthUser = Depends(get_admin_user)) -> dict[str, Any]:
    ensure_multi_user_mode()
    with get_db_connection() as conn:
        rows = conn.execute(
            "SELECT username, role, created_at FROM users ORDER BY role DESC, username ASC"
        ).fetchall()

    users = [
        {"username": row["username"], "role": row["role"], "created_at": row["created_at"]} for row in rows
    ]
    return {"users": users, "total": len(users)}


@app.post("/api/users", status_code=201)
def create_user(payload: UserCreatePayload, _: AuthUser = Depends(get_admin_user)) -> dict[str, str]:
    ensure_multi_user_mode()
    try:
        username = normalize_username(payload.username)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    password = payload.password.strip()
    if len(password) < PASSWORD_MIN_LENGTH:
        raise HTTPException(status_code=422, detail=f"Senha deve ter ao menos {PASSWORD_MIN_LENGTH} caracteres")

    if get_user(username):
        raise HTTPException(status_code=409, detail="Usuario ja existe")

    try:
        create_user_record(username, password, payload.role)
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail="Usuario ja existe") from exc

    return {"username": username, "role": payload.role}


@app.patch("/api/users/{username}/role")
def update_role(
    username: str, payload: UpdateRolePayload, current_admin: AuthUser = Depends(get_admin_user)
) -> dict[str, str]:
    ensure_multi_user_mode()
    try:
        target_username = normalize_username(username)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    if target_username == current_admin.username:
        raise HTTPException(status_code=400, detail="Nao e permitido alterar o proprio perfil")

    user = get_user(target_username)
    if not user:
        raise HTTPException(status_code=404, detail="Usuario nao encontrado")

    new_role = payload.role
    current_role = user["role"]
    if current_role == new_role:
        return {"username": target_username, "role": new_role}

    if current_role == "admin" and new_role == "user" and admin_count() <= 1:
        raise HTTPException(status_code=400, detail="Nao e permitido rebaixar o ultimo administrador")

    update_user_role(target_username, new_role)
    return {"username": target_username, "role": new_role}


@app.delete("/api/users/{username}")
def delete_user(username: str, current_admin: AuthUser = Depends(get_admin_user)) -> dict[str, str]:
    ensure_multi_user_mode()
    try:
        target_username = normalize_username(username)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    if target_username == current_admin.username:
        raise HTTPException(status_code=400, detail="Nao e permitido remover o proprio usuario")

    user = get_user(target_username)
    if not user:
        raise HTTPException(status_code=404, detail="Usuario nao encontrado")

    if user["role"] == "admin" and admin_count() <= 1:
        raise HTTPException(status_code=400, detail="Nao e permitido remover o ultimo administrador")

    with get_db_connection() as conn:
        conn.execute("DELETE FROM users WHERE username = ?", (target_username,))
        conn.commit()

    return {"username": target_username}


class EventWrite(BaseModel):
    data: str = Field(..., description="Data no formato YYYY-MM-DD")
    campanha: str = Field(default="")
    canal: str = Field(default="")
    direcionamento: str = Field(default="")
    status: str = Field(default="")
    produto: str = Field(default="")
    observacao: str = Field(default="")


def _iso_to_br_date(iso: str) -> str:
    """Converte YYYY-MM-DD para DD/MM/YYYY (formato da planilha)."""
    try:
        from datetime import datetime as _dt
        return _dt.strptime(iso, "%Y-%m-%d").strftime("%d/%m/%Y")
    except ValueError:
        return iso


def _build_sheet_row(headers: list[str], ev: EventWrite) -> list[str]:
    """Monta a lista de valores na ordem dos cabeçalhos da planilha."""
    field_map: dict[str, str] = {
        find_column(headers, ["data"]) or "": _iso_to_br_date(ev.data),
        find_column(headers, ["campanha", "assunto", "titulo", "title"]) or "": ev.campanha,
        find_column(headers, ["canal", "channel"]) or "": ev.canal,
        find_column(headers, ["direcionamento", "direcion", "target", "segmento"]) or "": ev.direcionamento,
        find_column(headers, ["status", "situacao", "situação"]) or "": ev.status,
        find_column(headers, ["produto", "product"]) or "": ev.produto,
        find_column(headers, ["observacao", "obs", "observation"]) or "": ev.observacao,
    }
    return [field_map.get(h, "") for h in headers]


@app.get("/api/events")
def get_events() -> dict[str, Any]:
    dataframe = load_google_sheet()
    if dataframe.empty:
        return {"events": [], "total": 0, "source": "google_sheets"}

    events = fetch_and_parse_csv_from_dataframe(dataframe)
    return {"events": events, "total": len(events), "source": "google_sheets"}


@app.post("/api/events")
def create_event(ev: EventWrite) -> dict[str, Any]:
    headers = get_sheet_headers()
    if not headers:
        raise HTTPException(status_code=500, detail="Nao foi possivel ler os cabecalhos da planilha")
    row_data = _build_sheet_row(headers, ev)
    new_row = append_calendar_row(row_data)
    return {"ok": True, "row": new_row}


@app.put("/api/events/{row}")
def update_event(row: int, ev: EventWrite) -> dict[str, Any]:
    if row < 2:
        raise HTTPException(status_code=400, detail="Indice de linha invalido")
    headers = get_sheet_headers()
    if not headers:
        raise HTTPException(status_code=500, detail="Nao foi possivel ler os cabecalhos da planilha")
    row_data = _build_sheet_row(headers, ev)
    update_calendar_row(row, row_data)
    return {"ok": True, "row": row}


@app.delete("/api/events/{row}")
def delete_event(row: int) -> dict[str, Any]:
    if row < 2:
        raise HTTPException(status_code=400, detail="Indice de linha invalido")
    delete_calendar_row(row)
    return {"ok": True, "row": row}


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
    property_id: str | None = Query(default=None),
) -> dict[str, Any]:
    effective_property_id = (property_id or "").strip() or GA4_PROPERTY_ID
    if not effective_property_id:
        raise HTTPException(status_code=500, detail="Variavel GA4_PROPERTY_ID nao configurada")

    try:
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
) -> dict[str, Any]:
    effective_property_id = GA4_PROPERTY_ID
    if not effective_property_id:
        raise HTTPException(status_code=500, detail="Variavel GA4_PROPERTY_ID nao configurada")

    target_year = year if year is not None else date.today().year
    target_month = month if month is not None else date.today().month

    try:
        return get_crm_funnel(effective_property_id, target_year, target_month)
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Falha ao consultar Google Analytics Data API") from exc


@app.get("/api/ga4/session-duration")
def ga4_session_duration(
    start: str = Query(pattern=r"^\d{4}-\d{2}-\d{2}$"),
    end: str = Query(pattern=r"^\d{4}-\d{2}-\d{2}$"),
) -> dict[str, Any]:
    if not GA4_PROPERTY_ID:
        raise HTTPException(status_code=500, detail="Variavel GA4_PROPERTY_ID nao configurada")
    try:
        return get_session_duration(GA4_PROPERTY_ID, start, end)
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
