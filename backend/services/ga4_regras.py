"""Regras da Receita GA4, editáveis pelo portal (Resultado Geral → Receita GA4).

- termos: palavras de origem/mídia (sessionSourceMedium) que marcam uma sessão como CRM.
  Valem para tudo que separa CRM no GA4 (receita, funil, assistidas, LTV, recorte de cupom).
- acoes: ações com cupom. Cada uma tem nome, cupons (exatos ou prefixos) e se soma
  a parte FORA do CRM na Receita GA4 (a parte via CRM já está nas compras de sessões CRM).

Tabela `ga4_regras` no dataset do portal, só acrescenta linhas: a versão vigente é a
mais recente e as antigas ficam como histórico (quem mudou e quando).
"""

from __future__ import annotations

import json
import logging
import re
import threading
import time
from datetime import datetime, timezone
from typing import Any

from google.cloud import bigquery

from backend.services.agente_planilha import _DATASET, _PROJECT_ID, _cliente

_log = logging.getLogger(__name__)

TABELA = "ga4_regras"
_TIMEOUT_S = 30
_CACHE_TTL_S = 60

PADRAO: dict[str, Any] = {
    "termos": ["email", "crm", "sms", "whatsapp", "push"],
    "acoes": [
        {
            "nome": "Carrinho abandonado",
            "tipo": "exato",
            "cupons": ["CARRINHO-100", "CARRINHO-50", "CARRINHO-30", "CARRINHO-15"],
            "soma": True,
        },
        {
            "nome": "Primeira compra",
            "tipo": "prefixo",
            "cupons": ["IPLACE2003", "IPLACE2006", "IPLACE2007"],
            "soma": True,
        },
    ],
}

_SCHEMA = [
    bigquery.SchemaField("regras", "STRING", mode="REQUIRED"),
    bigquery.SchemaField("atualizado_em", "TIMESTAMP", mode="REQUIRED"),
    bigquery.SchemaField("atualizado_por", "STRING"),
]

_lock = threading.Lock()
_cache: dict[str, Any] = {"em": 0.0, "regras": None, "meta": None, "tabela_ok": False}


class RegrasInvalidas(ValueError):
    pass


def _tabela() -> str:
    return f"{_PROJECT_ID}.{_DATASET}.{TABELA}"


def _garantir_tabela() -> None:
    if _cache["tabela_ok"]:
        return
    _cliente().create_table(bigquery.Table(_tabela(), schema=_SCHEMA), exists_ok=True, timeout=_TIMEOUT_S)
    _cache["tabela_ok"] = True


def validar(dados: Any) -> dict[str, Any]:
    """Normaliza e valida; levanta RegrasInvalidas com mensagem para a tela."""
    if not isinstance(dados, dict):
        raise RegrasInvalidas("Formato inválido")
    termos: list[str] = []
    for t in dados.get("termos") or []:
        t = str(t or "").strip().lower()
        if not t:
            continue
        if len(t) > 60:
            raise RegrasInvalidas(f"Termo muito longo: {t[:20]}…")
        if t not in termos:
            termos.append(t)
    if not termos:
        raise RegrasInvalidas("Informe pelo menos um termo de origem/mídia do CRM")

    acoes: list[dict[str, Any]] = []
    nomes: set[str] = set()
    for a in dados.get("acoes") or []:
        if not isinstance(a, dict):
            raise RegrasInvalidas("Ação inválida")
        nome = str(a.get("nome") or "").strip()
        if not nome:
            raise RegrasInvalidas("Toda ação precisa de um nome")
        if nome.lower() in nomes:
            raise RegrasInvalidas(f"Ação repetida: {nome}")
        nomes.add(nome.lower())
        tipo = str(a.get("tipo") or "exato").strip().lower()
        if tipo not in ("exato", "prefixo"):
            raise RegrasInvalidas(f"{nome}: tipo deve ser exato ou prefixo")
        cupons: list[str] = []
        for c in a.get("cupons") or []:
            c = str(c or "").strip().upper()
            if c and c not in cupons:
                cupons.append(c)
        if not cupons:
            raise RegrasInvalidas(f"{nome}: informe pelo menos um cupom")
        acoes.append({"nome": nome[:80], "tipo": tipo, "cupons": cupons, "soma": bool(a.get("soma"))})
    return {"termos": termos, "acoes": acoes}


def carregar(forcar: bool = False) -> dict[str, Any]:
    """Regras vigentes (cache de 1 min). Se o BigQuery falhar, usa o padrão para não
    derrubar os números do GA4."""
    with _lock:
        if not forcar and _cache["regras"] is not None and time.monotonic() - _cache["em"] < _CACHE_TTL_S:
            return _cache["regras"]
        regras, meta = PADRAO, None
        try:
            _garantir_tabela()
            linhas = list(_cliente().query(
                f"SELECT regras, atualizado_em, atualizado_por FROM `{_tabela()}` "
                "ORDER BY atualizado_em DESC LIMIT 1",
                timeout=_TIMEOUT_S,
            ).result(timeout=_TIMEOUT_S))
            if linhas:
                regras = validar(json.loads(linhas[0]["regras"]))
                meta = {
                    "atualizado_em": linhas[0]["atualizado_em"].isoformat(),
                    "atualizado_por": linhas[0]["atualizado_por"],
                }
        except Exception as exc:  # noqa: BLE001
            _log.warning("ga4_regras: usando regras padrao (%s)", exc)
            if _cache["regras"] is not None:
                return _cache["regras"]
        _cache.update(em=time.monotonic(), regras=regras, meta=meta)
        return regras


def metadados() -> dict[str, Any] | None:
    carregar()
    return _cache["meta"]


def salvar(dados: Any, usuario: str) -> dict[str, Any]:
    regras = validar(dados)
    _garantir_tabela()
    erros = _cliente().insert_rows_json(_tabela(), [{
        "regras": json.dumps(regras, ensure_ascii=False),
        "atualizado_em": datetime.now(timezone.utc).isoformat(),
        "atualizado_por": usuario,
    }], timeout=_TIMEOUT_S)
    if erros:
        raise RuntimeError(f"Falha ao gravar regras: {erros}")
    with _lock:
        _cache.update(em=time.monotonic(), regras=regras,
                      meta={"atualizado_em": datetime.now(timezone.utc).isoformat(), "atualizado_por": usuario})
    return regras


def crm_regex() -> str:
    """Regex do GA4 (FULL_REGEXP) para origem/mídia de CRM."""
    termos = carregar()["termos"]
    return r"(?i).*(" + "|".join(re.escape(t) for t in termos) + r").*"


def eh_crm(source_medium: str) -> bool:
    termos = carregar()["termos"]
    s = (source_medium or "").lower()
    return any(t in s for t in termos)
