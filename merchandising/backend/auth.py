"""Login do portal (HTTP Basic), com usuarios guardados no BigQuery.

A instancia gratuita do Render nao tem disco persistente, entao nada de
SQLite: os usuarios ficam na tabela <dataset>.usuarios. Um administrador
fixo (ADMIN_USER / ADMIN_PASSWORD) sempre entra, mesmo sem BigQuery.
"""

from __future__ import annotations

import base64
import hashlib
import os
import re
import secrets
import time
from typing import Literal

from google.cloud import bigquery
from pydantic import BaseModel

from . import bq

TABELA = "usuarios"
_SCHEMA = [
    bigquery.SchemaField("username", "STRING", mode="REQUIRED"),
    bigquery.SchemaField("password_hash", "STRING", mode="REQUIRED"),
    bigquery.SchemaField("role", "STRING", mode="REQUIRED"),
    bigquery.SchemaField("criado_em", "TIMESTAMP"),
    bigquery.SchemaField("criado_por", "STRING"),
]
_ITERACOES = 260_000
_CACHE_S = 60

ADMIN_USER = os.getenv("ADMIN_USER", "").strip().lower()
ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD", "")

Papel = Literal["admin", "user"]


class Usuario(BaseModel):
    username: str
    role: Papel


def normalizar(username: str) -> str:
    u = (username or "").strip().lower()
    if not re.fullmatch(r"[a-z0-9._-]{3,64}", u):
        raise ValueError("Usuario deve ter 3 a 64 caracteres: letras, numeros, ponto, _ ou -")
    return u


def gerar_hash(senha: str) -> str:
    sal = secrets.token_hex(16)
    h = hashlib.pbkdf2_hmac("sha256", senha.encode(), sal.encode(), _ITERACOES).hex()
    return f"pbkdf2${_ITERACOES}${sal}${h}"


def conferir_hash(senha: str, guardado: str) -> bool:
    try:
        _, it, sal, h = guardado.split("$")
        calc = hashlib.pbkdf2_hmac("sha256", senha.encode(), sal.encode(), int(it)).hex()
    except (ValueError, TypeError):
        return False
    return secrets.compare_digest(calc, h)


# --- cache dos usuarios (evita uma consulta ao BigQuery por requisicao) ---
_cache: dict[str, dict] = {}
_cache_em = 0.0


def _carregar(forcar: bool = False) -> dict[str, dict]:
    global _cache, _cache_em
    if not forcar and time.monotonic() - _cache_em < _CACHE_S:
        return _cache
    bq.garantir_tabela(TABELA, _SCHEMA)
    linhas = bq.consultar(f"SELECT username, password_hash, role, criado_em FROM `{bq.tabela(TABELA)}`")
    _cache = {l["username"]: l for l in linhas}
    _cache_em = time.monotonic()
    return _cache


def _invalidar() -> None:
    global _cache_em
    _cache_em = 0.0


def autenticar(username_bruto: str, senha: str) -> Usuario | None:
    try:
        username = normalizar(username_bruto)
    except ValueError:
        return None
    if ADMIN_USER and ADMIN_PASSWORD and secrets.compare_digest(username, ADMIN_USER):
        if secrets.compare_digest(senha, ADMIN_PASSWORD):
            return Usuario(username=username, role="admin")
        return None
    try:
        registro = _carregar().get(username)
    except bq.BQErro:
        return None
    if not registro or not conferir_hash(senha, registro["password_hash"]):
        return None
    return Usuario(username=username, role=registro["role"])


def ler_basic(header: str | None) -> tuple[str, str] | None:
    if not header or not header.startswith("Basic "):
        return None
    try:
        texto = base64.b64decode(header[6:].strip()).decode("utf-8")
    except (ValueError, UnicodeDecodeError):
        return None
    usuario, sep, senha = texto.partition(":")
    return (usuario, senha) if sep else None


# --- gestao de usuarios (so admin) ---

def listar() -> list[dict]:
    return sorted(
        (
            {
                "username": u["username"],
                "role": u["role"],
                "criado_em": u["criado_em"].isoformat() if u.get("criado_em") else None,
            }
            for u in _carregar(forcar=True).values()
        ),
        key=lambda u: u["username"],
    )


def criar(username: str, senha: str, role: Papel, por: str) -> None:
    username = normalizar(username)
    if username == ADMIN_USER:
        raise ValueError("Esse usuario e o administrador fixo")
    if username in _carregar(forcar=True):
        raise ValueError("Usuario ja existe")
    bq.consultar(
        f"INSERT `{bq.tabela(TABELA)}` (username, password_hash, role, criado_em, criado_por) "
        "VALUES (@u, @h, @r, CURRENT_TIMESTAMP(), @por)",
        [
            bigquery.ScalarQueryParameter("u", "STRING", username),
            bigquery.ScalarQueryParameter("h", "STRING", gerar_hash(senha)),
            bigquery.ScalarQueryParameter("r", "STRING", role),
            bigquery.ScalarQueryParameter("por", "STRING", por),
        ],
    )
    _invalidar()


def trocar_senha(username: str, senha: str) -> None:
    username = normalizar(username)
    if username not in _carregar(forcar=True):
        raise ValueError("Usuario nao encontrado")
    bq.consultar(
        f"UPDATE `{bq.tabela(TABELA)}` SET password_hash = @h WHERE username = @u",
        [
            bigquery.ScalarQueryParameter("u", "STRING", username),
            bigquery.ScalarQueryParameter("h", "STRING", gerar_hash(senha)),
        ],
    )
    _invalidar()


def remover(username: str) -> None:
    username = normalizar(username)
    bq.consultar(
        f"DELETE FROM `{bq.tabela(TABELA)}` WHERE username = @u",
        [bigquery.ScalarQueryParameter("u", "STRING", username)],
    )
    _invalidar()
