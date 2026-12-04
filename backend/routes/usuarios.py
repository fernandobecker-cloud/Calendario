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

_LOGIN = re.compile(r"^[a-z0-9._-]{3,64}$")
_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
Perfil = Literal["admin", "user", "comercial", "sac"]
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
    perfil: Perfil = "user"
    auditoria: bool = False
    metodo: Metodo = "teams"


class TesteTeams(BaseModel):
    email: str = Field(min_length=5, max_length=200)


class AlteraUsuario(BaseModel):
    nome: str | None = Field(default=None, min_length=2, max_length=120)
    email: str | None = Field(default=None, max_length=200)
    perfil: Perfil | None = None
    auditoria: bool | None = None
    ativo: bool | None = None
    metodo: Metodo | None = None


def _email(valor: str) -> str:
    valor = valor.strip().lower()
    if valor and not _EMAIL.fullmatch(valor):
        raise HTTPException(status_code=422, detail="E-mail invalido.")
    return valor


@router.get("")
async def listar(request: Request) -> dict[str, Any]:
    _admin(request)
    itens = await run_in_threadpool(usuarios.listar)
    return {"itens": itens, "total": len(itens), "logins_fixos": sorted(_logins_fixos())}


@router.post("", status_code=201)
async def criar(dados: NovoUsuario, request: Request) -> dict[str, Any]:
    admin = _admin(request)
    login = dados.login.strip().lower()
    if not _LOGIN.fullmatch(login):
        raise HTTPException(status_code=422, detail="Login: use 3 a 64 letras minusculas, numeros, ponto, _ ou -.")
    if login in _logins_fixos():
        raise HTTPException(status_code=409, detail="Esse login ja e usado por um login compartilhado.")
    email = _email(dados.email)
    if dados.metodo == "teams" and not email:
        raise HTTPException(status_code=422, detail="Para entrar com codigo no Teams, informe o e-mail corporativo.")
    try:
        provisoria = await run_in_threadpool(
            usuarios.criar, login, dados.nome.strip(), email, dados.perfil, dados.auditoria, dados.metodo, admin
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
