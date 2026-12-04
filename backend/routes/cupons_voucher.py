"""Cupons do voucher omnicanal da Emarsys (aba Adm). Só admin."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from starlette.concurrency import run_in_threadpool

from backend.services import cupons_voucher
from backend.services.emarsys_client import EmarsysError

router = APIRouter(prefix="/api/cupons-voucher", tags=["cupons-voucher"])


def _require_admin(request: Request) -> str:
    auth_user = getattr(request.state, "auth_user", None)
    if auth_user is None:
        raise HTTPException(status_code=401, detail="Nao autenticado")
    if getattr(auth_user, "role", None) != "admin":
        raise HTTPException(status_code=403, detail="Apenas administradores podem executar esta acao")
    return auth_user.username


@router.get("/pools")
async def pools(request: Request) -> dict[str, Any]:
    """Testa o acesso à API de vouchers listando os conjuntos."""
    _require_admin(request)
    try:
        itens = await run_in_threadpool(cupons_voucher.listar_pools)
    except (cupons_voucher.CuponsErro, EmarsysError) as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {"itens": itens, "total": len(itens), "base_url": cupons_voucher.COUPON_BASE_URL}


@router.get("/situacao")
async def situacao(request: Request) -> dict[str, Any]:
    _require_admin(request)
    return await run_in_threadpool(cupons_voucher.situacao)


@router.post("/sincronizar")
async def sincronizar(request: Request, completa: bool = Query(False)) -> dict[str, Any]:
    usuario = _require_admin(request)
    iniciou = cupons_voucher.sincronizar_em_segundo_plano(usuario, completa)
    if not iniciou:
        raise HTTPException(status_code=409, detail="Já existe uma sincronização de cupons em andamento.")
    return {"iniciada": True, "completa": completa}
