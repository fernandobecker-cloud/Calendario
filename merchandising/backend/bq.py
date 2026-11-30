"""Acesso ao BigQuery do portal de merchandising.

Usa o mesmo projeto Google do portal CRM, mas um dataset proprio
(BQ_DATASET, padrao "merchandising"), criado sozinho na primeira chamada.
"""

from __future__ import annotations

import json
import os
from functools import lru_cache
from typing import Any

from google.api_core.exceptions import NotFound
from google.cloud import bigquery
from google.oauth2.service_account import Credentials

PROJETO = os.getenv("BQ_PROJECT", "").strip()
DATASET = os.getenv("BQ_DATASET", "merchandising").strip()
LOCALIZACAO = os.getenv("BQ_LOCATION", "US").strip()
TIMEOUT_S = 60


class BQErro(RuntimeError):
    pass


@lru_cache(maxsize=1)
def cliente() -> bigquery.Client:
    bruto = os.getenv("GOOGLE_SERVICE_ACCOUNT", "").strip()
    if not PROJETO:
        raise BQErro("Variavel BQ_PROJECT nao configurada")
    if not bruto:
        raise BQErro("Variavel GOOGLE_SERVICE_ACCOUNT nao configurada")
    try:
        info = json.loads(bruto)
    except json.JSONDecodeError as exc:
        raise BQErro("GOOGLE_SERVICE_ACCOUNT contem JSON invalido") from exc
    credenciais = Credentials.from_service_account_info(
        info, scopes=["https://www.googleapis.com/auth/cloud-platform"]
    )
    return bigquery.Client(project=PROJETO, credentials=credenciais)


def tabela(nome: str) -> str:
    return f"{PROJETO}.{DATASET}.{nome}"


def consultar(sql: str, params: list[Any] | None = None) -> list[dict[str, Any]]:
    try:
        job = cliente().query(sql, job_config=bigquery.QueryJobConfig(query_parameters=params or []))
        return [dict(linha.items()) for linha in job.result(timeout=TIMEOUT_S)]
    except BQErro:
        raise
    except Exception as exc:
        raise BQErro(f"Falha no BigQuery: {exc}") from exc


_prontas: set[str] = set()


def garantir_tabela(nome: str, schema: list[bigquery.SchemaField]) -> None:
    """Cria dataset e tabela se ainda nao existirem (uma vez por processo)."""
    if nome in _prontas:
        return
    c = cliente()
    try:
        c.get_dataset(f"{PROJETO}.{DATASET}")
    except NotFound:
        ds = bigquery.Dataset(f"{PROJETO}.{DATASET}")
        ds.location = LOCALIZACAO
        c.create_dataset(ds, exists_ok=True)
    try:
        c.get_table(tabela(nome))
    except NotFound:
        c.create_table(bigquery.Table(tabela(nome), schema=schema), exists_ok=True)
    _prontas.add(nome)
