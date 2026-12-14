"""Resultado de uma campanha de WhatsApp disparada pela Omnichat, para o card do calendário.

Eventos marcados como "Omni" no calendário não têm dados no Open Data da Emarsys.
Aqui o resultado vem dos envios da Omnichat que o portal já guarda no BigQuery
(mesma fonte da aba Resultados NPI, ver `open_data._omni_envios_sql`):

- envios, entregues e lidas: disparos do template (nome exato, sem diferenciar
  maiúsculas) do dia do evento até 7 dias depois;
- pedidos e receita: mesma atribuição da aba Resultados NPI (`calcular_npi_canal`),
  ou seja, compra em até 7 dias depois do envio, com o toque da Omni tendo
  prioridade sobre e-mail e SMS da Emarsys.
"""

from __future__ import annotations

import threading
import time
from datetime import date, timedelta
from typing import Any

from google.cloud import bigquery

JANELA_DIAS = 7
_CACHE_TTL_S = 15 * 60
_cache: dict[tuple[str, str], tuple[float, dict[str, Any]]] = {}
_templates: dict[str, Any] = {"em": 0.0, "itens": None}
_lock = threading.Lock()


def _metricas(nome: str, inicio: str, fim: str) -> list[dict[str, Any]]:
    from backend.event_sources import run_bigquery_records
    from backend.routes import open_data as od

    flag = "LOWER(CAST({c} AS STRING)) IN ('1', 'true')"
    sql = f"""
SELECT
  template_title,
  MIN(DATE(campaign_message_created_at, 'America/Sao_Paulo')) AS primeiro_envio,
  MAX(DATE(campaign_message_created_at, 'America/Sao_Paulo')) AS ultimo_envio,
  COUNT(DISTINCT campaign_message_id) AS envios,
  COUNT(DISTINCT IF({flag.format(c='delivered')}, campaign_message_id, NULL)) AS entregues,
  COUNT(DISTINCT IF({flag.format(c='`read`')}, campaign_message_id, NULL)) AS lidas
FROM {od._omni_envios_sql()}
WHERE LOWER(TRIM(template_title)) = LOWER(TRIM(@nome))
  AND DATE(campaign_message_created_at, 'America/Sao_Paulo') BETWEEN @inicio AND @fim
GROUP BY template_title
ORDER BY envios DESC
""".strip()
    return run_bigquery_records(
        sql, od.BASE_VENDAS_BQ_PROJECT, location=od.EMARSYS_OPEN_DATA_LOCATION or None, timeout=60,
        params=[
            bigquery.ScalarQueryParameter("nome", "STRING", nome),
            bigquery.ScalarQueryParameter("inicio", "DATE", inicio),
            bigquery.ScalarQueryParameter("fim", "DATE", fim),
        ],
    )


def montar(metricas: list[dict[str, Any]], disparos: list[dict[str, Any]]) -> dict[str, Any]:
    """Junta as métricas de envio com a receita atribuída por template."""
    titulos = {str(m.get("template_title") or "") for m in metricas}
    receita, pedidos = 0.0, set()
    for d in disparos:
        if d.get("canal") == "whatsapp_omni" and d.get("disparo_id") in titulos:
            receita += float(d.get("receita") or 0)
            pedidos |= set(d.get("pedidos") or ())
    itens = [
        {
            "template": str(m.get("template_title") or ""),
            "primeiro_envio": m["primeiro_envio"].isoformat() if isinstance(m.get("primeiro_envio"), date) else m.get("primeiro_envio"),
            "ultimo_envio": m["ultimo_envio"].isoformat() if isinstance(m.get("ultimo_envio"), date) else m.get("ultimo_envio"),
            "envios": int(m.get("envios") or 0),
            "entregues": int(m.get("entregues") or 0),
            "lidas": int(m.get("lidas") or 0),
        }
        for m in metricas
    ]
    return {
        "itens": itens,
        "envios": sum(i["envios"] for i in itens),
        "entregues": sum(i["entregues"] for i in itens),
        "lidas": sum(i["lidas"] for i in itens),
        "pedidos": len(pedidos),
        "receita": round(receita, 2),
    }


def resultado(nome: str, data: str) -> dict[str, Any]:
    nome = nome.strip()
    chave = (nome.lower(), data)
    with _lock:
        guardado = _cache.get(chave)
        if guardado and time.monotonic() - guardado[0] < _CACHE_TTL_S:
            return guardado[1]

    from backend.routes.open_data import calcular_npi_canal

    inicio = date.fromisoformat(data)
    fim = inicio + timedelta(days=JANELA_DIAS)
    metricas = _metricas(nome, inicio.isoformat(), fim.isoformat())
    disparos: list[dict[str, Any]] = []
    ultimo_pedido = None
    if metricas:
        calc = calcular_npi_canal(
            inicio.isoformat(), fim.isoformat(),
            sorted({str(m["template_title"]) for m in metricas}), JANELA_DIAS,
        )
        disparos = calc["disparos"]
        ultimo_pedido = calc.get("ultimo_pedido")
    saida = {
        **montar(metricas, disparos),
        "nome": nome,
        "inicio": inicio.isoformat(),
        "fim": fim.isoformat(),
        "janela_dias": JANELA_DIAS,
        "ultimo_pedido": ultimo_pedido,
    }
    with _lock:
        _cache[chave] = (time.monotonic(), saida)
    return saida


def templates() -> list[dict[str, Any]]:
    """Templates da Omnichat com envio nos últimos 120 dias, para sugerir o nome no formulário."""
    with _lock:
        if _templates["itens"] is not None and time.monotonic() - _templates["em"] < _CACHE_TTL_S:
            return _templates["itens"]

    from backend.event_sources import run_bigquery_records
    from backend.routes import open_data as od

    sql = f"""
SELECT template_title, MAX(DATE(campaign_message_created_at, 'America/Sao_Paulo')) AS ultimo_envio
FROM {od._omni_envios_sql()}
WHERE template_title IS NOT NULL AND TRIM(template_title) != ''
  AND DATE(campaign_message_created_at, 'America/Sao_Paulo') >= DATE_SUB(CURRENT_DATE('America/Sao_Paulo'), INTERVAL 120 DAY)
GROUP BY template_title
ORDER BY ultimo_envio DESC
LIMIT 300
""".strip()
    linhas = run_bigquery_records(sql, od.BASE_VENDAS_BQ_PROJECT, location=od.EMARSYS_OPEN_DATA_LOCATION or None, timeout=30)
    itens = [
        {"template": str(r.get("template_title") or ""),
         "ultimo_envio": r["ultimo_envio"].isoformat() if isinstance(r.get("ultimo_envio"), date) else r.get("ultimo_envio")}
        for r in linhas
    ]
    with _lock:
        _templates.update(em=time.monotonic(), itens=itens)
    return itens


def ultimos_envios(nomes: list[str], desde: date) -> dict[str, date]:
    """{template em minúsculas: último dia com envio}, para o status automático."""
    if not nomes:
        return {}
    from backend.event_sources import run_bigquery_records
    from backend.routes import open_data as od

    if not od.BASE_VENDAS_BQ_PROJECT:
        return {}
    sql = f"""
SELECT LOWER(TRIM(template_title)) AS nome, MAX(DATE(campaign_message_created_at, 'America/Sao_Paulo')) AS ultimo
FROM {od._omni_envios_sql()}
WHERE LOWER(TRIM(template_title)) IN UNNEST(@nomes)
  AND DATE(campaign_message_created_at, 'America/Sao_Paulo') >= @desde
GROUP BY 1
""".strip()
    linhas = run_bigquery_records(
        sql, od.BASE_VENDAS_BQ_PROJECT, location=od.EMARSYS_OPEN_DATA_LOCATION or None, timeout=60,
        params=[bigquery.ArrayQueryParameter("nomes", "STRING", nomes),
                bigquery.ScalarQueryParameter("desde", "DATE", desde.isoformat())],
    )
    return {str(r["nome"]): r["ultimo"] for r in linhas if r.get("nome") and isinstance(r.get("ultimo"), date)}
