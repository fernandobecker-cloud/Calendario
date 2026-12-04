"""Cadastro de logins individuais (aba Adm > Usuários). Só admin."""

from __future__ import annotations

import os
import re
import sqlite3
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from backend.services import usuarios

router = APIRouter(prefix="/api/usuarios", tags=["usuarios"])
perfis_router = APIRouter(prefix="/api/perfis", tags=["perfis"])

_LOGIN = re.compile(r"^[a-z0-9._-]{3,64}$")
_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
Metodo = Literal["teams", "senha"]


def _admin(request: Request) -> str:
    user = getattr(request.state, "auth_user", None)
    if user is None:
        raise HTTPException(status_code=401, detail="Nao autenticado")
    if getattr(user, "role", None) != "admin":
        raise HTTPException(status_code=403, detail="Apenas administradores podem executar esta acao")
    return user.username


def _logins_fixos() -> set[str]:
    nomes = (os.getenv(f"AUTH_USERNAME{s}", "").strip().lower() for s in ("", "_2", "_3", "_4"))
    return {n for n in nomes if n}


class NovoUsuario(BaseModel):
    login: str = Field(min_length=3, max_length=64)
    nome: str = Field(min_length=2, max_length=120)
    email: str = Field(default="", max_length=200)
    perfil: str = Field(default="user", min_length=1, max_length=64)
    metodo: Metodo = "teams"


class TesteTeams(BaseModel):
    email: str = Field(min_length=5, max_length=200)


class AlteraUsuario(BaseModel):
    nome: str | None = Field(default=None, min_length=2, max_length=120)
    email: str | None = Field(default=None, max_length=200)
    perfil: str | None = Field(default=None, min_length=1, max_length=64)
    ativo: bool | None = None
    metodo: Metodo | None = None


def _perfil_valido(perfil: str) -> str:
    if perfil != "admin" and usuarios.buscar_perfil(perfil) is None:
        raise HTTPException(status_code=422, detail="Perfil inexistente.")
    return perfil


def _email(valor: str) -> str:
    valor = valor.strip().lower()
    if valor and not _EMAIL.fullmatch(valor):
        raise HTTPException(status_code=422, detail="E-mail invalido.")
    return valor


@router.get("")
async def listar(request: Request) -> dict[str, Any]:
    _admin(request)
    itens = await run_in_threadpool(usuarios.listar)
    perfis = await run_in_threadpool(usuarios.listar_perfis)
    return {"itens": itens, "total": len(itens), "logins_fixos": sorted(_logins_fixos()),
            "perfis": [{"id": "admin", "nome": "Admin"}] + [{"id": p["id"], "nome": p["nome"]} for p in perfis]}


@router.post("", status_code=201)
async def criar(dados: NovoUsuario, request: Request) -> dict[str, Any]:
    admin = _admin(request)
    login = dados.login.strip().lower()
    if not _LOGIN.fullmatch(login):
        raise HTTPException(status_code=422, detail="Login: use 3 a 64 letras minusculas, numeros, ponto, _ ou -.")
    if login in _logins_fixos():
        raise HTTPException(status_code=409, detail="Esse login ja e usado por um login compartilhado.")
    email = _email(dados.email)
    await run_in_threadpool(_perfil_valido, dados.perfil)
    if dados.metodo == "teams" and not email:
        raise HTTPException(status_code=422, detail="Para entrar com codigo no Teams, informe o e-mail corporativo.")
    try:
        provisoria = await run_in_threadpool(
            usuarios.criar, login, dados.nome.strip(), email, dados.perfil, False, dados.metodo, admin
        )
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail="Ja existe um usuario com esse login.") from exc
    resposta: dict[str, Any] = {"login": login, "metodo": dados.metodo, "senha_provisoria": provisoria}
    if dados.metodo == "teams":
        resposta["boas_vindas_erro"] = await run_in_threadpool(usuarios.enviar_boas_vindas, login)
    return resposta


@router.post("/{login}/boas-vindas")
async def boas_vindas(login: str, request: Request) -> dict[str, Any]:
    """Reenvia a mensagem de boas-vindas no Teams."""
    _admin(request)
    if await run_in_threadpool(usuarios.buscar, login) is None:
        raise HTTPException(status_code=404, detail="Usuario nao encontrado.")
    erro = await run_in_threadpool(usuarios.enviar_boas_vindas, login)
    if erro:
        raise HTTPException(status_code=502, detail=erro)
    return {"ok": True}


@router.post("/teste-teams")
async def teste_teams(dados: TesteTeams, request: Request) -> dict[str, Any]:
    """Manda uma mensagem de teste pelo fluxo do Teams (confere a configuracao)."""
    admin = _admin(request)
    erro = await run_in_threadpool(
        usuarios.enviar_teams, _email(dados.email) or dados.email,
        "Teste do Portal CRM", [f"Se você recebeu esta mensagem, o envio do código de acesso está funcionando. (pedido por {admin})"],
    )
    if erro:
        raise HTTPException(status_code=502, detail=erro)
    return {"ok": True}


@router.patch("/{login}")
async def alterar(login: str, dados: AlteraUsuario, request: Request) -> dict[str, Any]:
    admin = _admin(request)
    atual = await run_in_threadpool(usuarios.buscar, login)
    if atual is None:
        raise HTTPException(status_code=404, detail="Usuario nao encontrado.")
    campos = dados.model_dump(exclude_none=True)
    metodo = campos.pop("metodo", None)
    if "email" in campos:
        campos["email"] = _email(campos["email"])
    email_final = campos.get("email", atual["email"])
    if metodo == "teams" and not email_final:
        raise HTTPException(status_code=422, detail="Para entrar com codigo no Teams, informe o e-mail corporativo.")
    if "nome" in campos:
        campos["nome"] = campos["nome"].strip()
    if "perfil" in campos:
        await run_in_threadpool(_perfil_valido, campos["perfil"])

    perde_admin = atual["perfil"] == "admin" and atual["ativo"] and (
        campos.get("perfil", "admin") != "admin" or campos.get("ativo") is False
    )
    if perde_admin and login == admin:
        raise HTTPException(status_code=400, detail="Voce nao pode tirar o seu proprio acesso de admin.")
    await run_in_threadpool(usuarios.atualizar, login, campos)
    resposta: dict[str, Any] = {"login": login, **campos}
    if metodo and metodo != atual["metodo"]:
        if metodo == "teams":
            await run_in_threadpool(usuarios.passar_para_teams, login)
            resposta["boas_vindas_erro"] = await run_in_threadpool(usuarios.enviar_boas_vindas, login)
        else:
            resposta["senha_provisoria"] = await run_in_threadpool(usuarios.nova_senha_provisoria, login)
        resposta["metodo"] = metodo
    return resposta


@router.post("/{login}/senha-provisoria")
async def senha_provisoria(login: str, request: Request) -> dict[str, Any]:
    _admin(request)
    if await run_in_threadpool(usuarios.buscar, login) is None:
        raise HTTPException(status_code=404, detail="Usuario nao encontrado.")
    provisoria = await run_in_threadpool(usuarios.nova_senha_provisoria, login)
    return {"login": login, "senha_provisoria": provisoria}


# ------------------------------------------------- Perfis de acesso (Adm) ----

# Perfil usado por cada login compartilhado (variáveis de ambiente) — não pode ser excluído enquanto o login existir.
_PERFIL_DO_LOGIN_FIXO = {"": "user", "_3": "comercial", "_4": "sac"}


def _perfis_em_uso_por_login_fixo() -> dict[str, str]:
    uso = {}
    for sufixo, perfil in _PERFIL_DO_LOGIN_FIXO.items():
        login = os.getenv(f"AUTH_USERNAME{sufixo}", "").strip()
        if login:
            uso[perfil] = login
    return uso


class PerfilDados(BaseModel):
    nome: str = Field(min_length=2, max_length=60)
    abas: list[str] = []
    edita_calendario: bool = False


class PerfilAltera(BaseModel):
    nome: str | None = Field(default=None, min_length=2, max_length=60)
    abas: list[str] | None = None
    edita_calendario: bool | None = None


@perfis_router.get("")
async def perfis_listar(request: Request) -> dict[str, Any]:
    _admin(request)
    itens = await run_in_threadpool(usuarios.listar_perfis)
    fixos = _perfis_em_uso_por_login_fixo()
    for p in itens:
        p["login_compartilhado"] = fixos.get(p["id"])
    return {"itens": itens, "abas": [{"id": k, "nome": n} for k, n in usuarios.ABAS]}


@perfis_router.post("", status_code=201)
async def perfis_criar(dados: PerfilDados, request: Request) -> dict[str, Any]:
    _admin(request)
    nome = dados.nome.strip()
    if nome.lower() == "admin":
        raise HTTPException(status_code=409, detail="O nome Admin e reservado.")
    try:
        pid = await run_in_threadpool(usuarios.criar_perfil, nome, dados.abas, dados.edita_calendario)
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail="Ja existe um perfil com esse nome.") from exc
    return {"id": pid}


@perfis_router.patch("/{perfil_id}")
async def perfis_alterar(perfil_id: str, dados: PerfilAltera, request: Request) -> dict[str, Any]:
    _admin(request)
    if await run_in_threadpool(usuarios.buscar_perfil, perfil_id) is None:
        raise HTTPException(status_code=404, detail="Perfil nao encontrado.")
    nome = dados.nome.strip() if dados.nome is not None else None
    if nome is not None and nome.lower() == "admin":
        raise HTTPException(status_code=409, detail="O nome Admin e reservado.")
    try:
        await run_in_threadpool(usuarios.atualizar_perfil, perfil_id, nome, dados.abas, dados.edita_calendario)
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail="Ja existe um perfil com esse nome.") from exc
    return {"ok": True}


@perfis_router.delete("/{perfil_id}")
async def perfis_excluir(perfil_id: str, request: Request) -> dict[str, Any]:
    _admin(request)
    if await run_in_threadpool(usuarios.buscar_perfil, perfil_id) is None:
        raise HTTPException(status_code=404, detail="Perfil nao encontrado.")
    login_fixo = _perfis_em_uso_por_login_fixo().get(perfil_id)
    if login_fixo:
        raise HTTPException(status_code=409, detail=f"O login compartilhado '{login_fixo}' usa este perfil. "
                                                    "Desligue esse login no Render antes de excluir.")
    pessoas = await run_in_threadpool(usuarios.usuarios_no_perfil, perfil_id)
    if pessoas:
        raise HTTPException(status_code=409, detail="Mude o perfil destas pessoas antes de excluir: " + ", ".join(pessoas))
    await run_in_threadpool(usuarios.excluir_perfil, perfil_id)
    return {"ok": True}
