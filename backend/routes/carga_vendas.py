"""Carga de vendas (vendas_iplace) pelo portal, no lugar do notebook do Colab. Só admin."""

from __future__ import annotations

import tempfile
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from starlette.concurrency import run_in_threadpool

from backend.services import carga_vendas

router = APIRouter(prefix="/api/carga-vendas", tags=["carga-vendas"])

_MAX_BYTES = 100 * 1024 * 1024


def _require_admin(request: Request) -> str:
    auth_user = getattr(request.state, "auth_user", None)
    if auth_user is None:
        raise HTTPException(status_code=401, detail="Nao autenticado")
    if getattr(auth_user, "role", None) != "admin":
        raise HTTPException(status_code=403, detail="Apenas administradores podem executar esta acao")
    return auth_user.username


def _erro(exc: Exception) -> HTTPException:
    if isinstance(exc, carga_vendas.CargaInvalida):
        return HTTPException(status_code=400, detail=str(exc))
    return HTTPException(status_code=502, detail=str(exc))


@router.post("/previa")
async def previa(request: Request, arquivo: str = Query("vendas.xlsx", max_length=200)) -> dict[str, Any]:
    """Recebe o arquivo cru no corpo, valida e devolve a prévia (não grava nada)."""
    _require_admin(request)
    tamanho = 0
    with tempfile.NamedTemporaryFile(suffix=Path(arquivo).suffix.lower()) as tmp:
        async for parte in request.stream():
            tamanho += len(parte)
            if tamanho > _MAX_BYTES:
                raise HTTPException(status_code=400, detail="Arquivo maior que 100 MB.")
            tmp.write(parte)
        tmp.flush()
        if not tamanho:
            raise HTTPException(status_code=400, detail="Arquivo vazio.")
        try:
            return await run_in_threadpool(carga_vendas.preparar, tmp.name, arquivo)
        except (carga_vendas.CargaInvalida, carga_vendas.CargaErroBQ) as exc:
            raise _erro(exc) from exc


@router.post("/confirmar")
async def confirmar(request: Request, token: str = Query(..., max_length=64)) -> dict[str, Any]:
    usuario = _require_admin(request)
    try:
        return await run_in_threadpool(carga_vendas.confirmar, token, usuario)
    except (carga_vendas.CargaInvalida, carga_vendas.CargaErroBQ) as exc:
        raise _erro(exc) from exc


@router.get("/distribuicao")
async def distribuicao(request: Request) -> dict[str, Any]:
    _require_admin(request)
    try:
        return {"por_mes": await run_in_threadpool(carga_vendas.distribuicao_por_mes, 6), "tabela": carga_vendas._ref()}
    except carga_vendas.CargaErroBQ as exc:
        raise _erro(exc) from exc
