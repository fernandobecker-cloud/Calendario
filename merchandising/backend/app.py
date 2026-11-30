"""Portal de Merchandising - API FastAPI + frontend React (frontend/dist)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel, Field

from . import auth, bq

RAIZ = Path(__file__).resolve().parent.parent
DIST = RAIZ / "frontend" / "dist"

app = FastAPI(title="Portal Merchandising", docs_url=None, redoc_url=None)


@app.middleware("http")
async def exigir_login(request: Request, call_next: Any) -> Response:
    """Tudo em /api exige login; HTML, assets e /health abrem sem login."""
    request.state.usuario = None
    if not request.url.path.startswith("/api"):
        return await call_next(request)
    cred = auth.ler_basic(request.headers.get("Authorization"))
    # Em thread: a 1a checagem do minuto consulta o BigQuery e nao pode travar o loop.
    usuario = await run_in_threadpool(auth.autenticar, *cred) if cred else None
    if not usuario:
        # Sem WWW-Authenticate para o navegador nao abrir o popup nativo.
        return JSONResponse({"detail": "Nao autorizado"}, status_code=401)
    request.state.usuario = usuario
    return await call_next(request)


def usuario_atual(request: Request) -> auth.Usuario:
    usuario = getattr(request.state, "usuario", None)
    if not usuario:
        raise HTTPException(status_code=401, detail="Nao autorizado")
    return usuario


def so_admin(usuario: auth.Usuario = Depends(usuario_atual)) -> auth.Usuario:
    if usuario.role != "admin":
        raise HTTPException(status_code=403, detail="Apenas administradores")
    return usuario


def _erro_bq(exc: Exception) -> HTTPException:
    return HTTPException(status_code=502, detail=str(exc))


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/me")
def me(usuario: auth.Usuario = Depends(usuario_atual)) -> auth.Usuario:
    return usuario


@app.get("/api/status")
def status(usuario: auth.Usuario = Depends(usuario_atual)) -> dict[str, Any]:
    """Confere se o portal consegue falar com o BigQuery."""
    try:
        bq.consultar("SELECT 1 AS ok")
        return {"bigquery": "ok", "projeto": bq.PROJETO, "dataset": bq.DATASET}
    except bq.BQErro as exc:
        return {"bigquery": "erro", "detalhe": str(exc), "projeto": bq.PROJETO, "dataset": bq.DATASET}


# --- usuarios ---

class NovoUsuario(BaseModel):
    username: str = Field(min_length=3, max_length=64)
    password: str = Field(min_length=8, max_length=128)
    role: auth.Papel = "user"


class NovaSenha(BaseModel):
    password: str = Field(min_length=8, max_length=128)


@app.get("/api/usuarios")
def listar_usuarios(_: auth.Usuario = Depends(so_admin)) -> dict[str, Any]:
    try:
        return {"usuarios": auth.listar(), "admin_fixo": auth.ADMIN_USER or None}
    except bq.BQErro as exc:
        raise _erro_bq(exc) from exc


@app.post("/api/usuarios", status_code=201)
def criar_usuario(dados: NovoUsuario, admin: auth.Usuario = Depends(so_admin)) -> dict[str, str]:
    try:
        auth.criar(dados.username, dados.password, dados.role, admin.username)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except bq.BQErro as exc:
        raise _erro_bq(exc) from exc
    return {"status": "criado"}


@app.put("/api/usuarios/{username}/senha")
def redefinir_senha(username: str, dados: NovaSenha, _: auth.Usuario = Depends(so_admin)) -> dict[str, str]:
    try:
        auth.trocar_senha(username, dados.password)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except bq.BQErro as exc:
        raise _erro_bq(exc) from exc
    return {"status": "ok"}


@app.delete("/api/usuarios/{username}")
def remover_usuario(username: str, admin: auth.Usuario = Depends(so_admin)) -> dict[str, str]:
    if username.strip().lower() == admin.username:
        raise HTTPException(status_code=400, detail="Voce nao pode remover a si mesmo")
    try:
        auth.remover(username)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except bq.BQErro as exc:
        raise _erro_bq(exc) from exc
    return {"status": "removido"}


@app.put("/api/me/senha")
def trocar_minha_senha(dados: NovaSenha, usuario: auth.Usuario = Depends(usuario_atual)) -> dict[str, str]:
    if usuario.username == auth.ADMIN_USER:
        raise HTTPException(status_code=400, detail="A senha do admin fixo e trocada na variavel ADMIN_PASSWORD do Render")
    try:
        auth.trocar_senha(usuario.username, dados.password)
    except (ValueError, bq.BQErro) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"status": "ok"}


# --- frontend (SPA) ---

@app.get("/{caminho:path}", include_in_schema=False)
def frontend(caminho: str) -> Response:
    if caminho.startswith("api/"):
        raise HTTPException(status_code=404)
    arquivo = (DIST / caminho).resolve()
    if caminho and arquivo.is_file() and DIST.resolve() in arquivo.parents:
        return FileResponse(arquivo)
    index = DIST / "index.html"
    if not index.is_file():
        return JSONResponse({"detail": "Frontend nao compilado (rode npm run build em frontend/)"}, status_code=503)
    return FileResponse(index, headers={"Cache-Control": "no-cache"})
