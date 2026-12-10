"""Monitor de eventos externos da Emarsys (Adm > Monitor de eventos). Só admin.

Fonte: tabela `external_events_<conta>` do Open Data. Ela guarda só QUE o evento
chegou (contato, tipo, hora), não o conteúdo (qual status da transportadora).
Por isso a checagem do Microstatus usa a sequência do pedido: quem recebeu
"Faturado" deveria receber depois eventos de "Microstatus" (transporte). Como a
tabela não tem número do pedido, a conta é por contato (aproximação: um cliente
com dois pedidos no período conta uma vez, a partir do primeiro Faturado).
"""

from __future__ import annotations

import os
import time
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from google.cloud import bigquery
from starlette.concurrency import run_in_threadpool

from backend.event_sources import run_bigquery_records
from backend.routes import open_data as od

router = APIRouter(prefix="/api/eventos-externos", tags=["eventos-externos"])

TABELA = os.getenv("EMARSYS_OPEN_DATA_EXTERNAL_EVENTS_TABLE", "external_events_1091660394").strip()
FATURADO = int(os.getenv("EVENTO_FATURADO_ID", "2653"))
MICROSTATUS = int(os.getenv("EVENTO_MICROSTATUS_ID", "2652"))
_TZ = "America/Sao_Paulo"
_LIMITE_LISTA = 200
# Rajada: todos os Microstatus do cliente chegaram dentro de poucos minutos (lote atrasado).
_RAJADA_MIN = 10

# Nomes conhecidos (tela Eventos externos da Emarsys, dez/2026) - usados se a API não responder.
_NOMES_PADRAO = {
    2652: "Microstatus", 2653: "Faturado", 2654: "Cancelado", 2655: "Aprovado", 2656: "Recebido",
    2657: "Retirado em loja", 2865: "Token", 3031: "Token_email", 3032: "Token_sms",
    3428: "pedido_retire_aprovado", 3429: "pedido_retire_recebido", 3430: "pedido_retire_faturado",
    3431: "pedido_retire_10dias", 3517: "at_pronto_retirada", 4557: "Codigo_abecs",
}
_cache_nomes: dict[str, Any] = {"em": 0.0, "nomes": None}


def _admin(request: Request) -> None:
    user = getattr(request.state, "auth_user", None)
    if user is None:
        raise HTTPException(status_code=401, detail="Nao autenticado")
    if getattr(user, "role", None) != "admin":
        raise HTTPException(status_code=403, detail="Apenas administradores podem executar esta acao")


def _nomes_eventos() -> tuple[dict[int, str], str]:
    """{id: nome} dos eventos externos, pela API da Emarsys (cache de 6 h)."""
    if _cache_nomes["nomes"] is not None and time.monotonic() - _cache_nomes["em"] < 6 * 3600:
        return _cache_nomes["nomes"], "api"
    try:
        from backend.services.emarsys_client import EmarsysClient

        dados = EmarsysClient()._request("GET", "/event").get("data") or []
        nomes = {int(e["id"]): str(e.get("name") or "") for e in dados if str(e.get("id", "")).isdigit()}
        if nomes:
            _cache_nomes.update(em=time.monotonic(), nomes=nomes)
            return nomes, "api"
    except Exception:  # noqa: BLE001 - sem API, usa a lista fixa
        pass
    return dict(_NOMES_PADRAO), "lista fixa"


def _tabela() -> str:
    return f"{od._quote_identifier(od.EMARSYS_OPEN_DATA_PROJECT_ID)}.{od._quote_identifier(od.EMARSYS_OPEN_DATA_DATASET)}.{od._quote_identifier(TABELA)}"


def _rodar(sql: str, params: list) -> list[dict[str, Any]]:
    return run_bigquery_records(sql, od.EMARSYS_OPEN_DATA_PROJECT_ID,
                                location=od.EMARSYS_OPEN_DATA_LOCATION or None, timeout=120, params=params)


def _volume(dias: int) -> list[dict[str, Any]]:
    sql = f"""
SELECT
  event_type_id,
  FORMAT_TIMESTAMP('%Y-%m-%dT%H:00', event_time, '{_TZ}') AS hora,
  COUNT(*) AS eventos,
  COUNT(DISTINCT contact_id) AS contatos,
  MAX(event_time) AS ultimo
FROM `{_tabela()}`
WHERE partitiontime >= TIMESTAMP(DATE_SUB(CURRENT_DATE(), INTERVAL @dias DAY))
  AND event_time >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL @dias DAY)
GROUP BY 1, 2
"""
    return _rodar(sql, [bigquery.ScalarQueryParameter("dias", "INT64", dias)])


def _sequencia(dias: int, espera: int, prazo: int) -> list[dict[str, Any]]:
    sql = f"""
WITH fat AS (
  SELECT CAST(contact_id AS STRING) AS contact_id, MIN(event_time) AS faturado_em, COUNT(*) AS faturados
  FROM `{_tabela()}`
  WHERE event_type_id = @faturado
    AND partitiontime >= TIMESTAMP(DATE_SUB(CURRENT_DATE(), INTERVAL @dias + @espera + 1 DAY))
    AND event_time BETWEEN TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL @dias + @espera DAY)
                       AND TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL @espera DAY)
  GROUP BY 1
),
ms AS (
  SELECT CAST(contact_id AS STRING) AS contact_id, event_time
  FROM `{_tabela()}`
  WHERE event_type_id = @micro
    AND partitiontime >= TIMESTAMP(DATE_SUB(CURRENT_DATE(), INTERVAL @dias + @espera + 1 DAY))
)
SELECT
  f.contact_id, f.faturado_em, f.faturados,
  COUNT(m.event_time) AS microstatus,
  ARRAY_AGG(m.event_time IGNORE NULLS ORDER BY m.event_time LIMIT 30) AS tempos
FROM fat f
LEFT JOIN ms m
  ON m.contact_id = f.contact_id
 AND m.event_time >= f.faturado_em
 AND m.event_time < TIMESTAMP_ADD(f.faturado_em, INTERVAL @prazo DAY)
GROUP BY 1, 2, 3
"""
    return _rodar(sql, [
        bigquery.ScalarQueryParameter("faturado", "INT64", FATURADO),
        bigquery.ScalarQueryParameter("micro", "INT64", MICROSTATUS),
        bigquery.ScalarQueryParameter("dias", "INT64", dias),
        bigquery.ScalarQueryParameter("espera", "INT64", espera),
        bigquery.ScalarQueryParameter("prazo", "INT64", prazo),
    ])


def _iso(v: Any) -> str | None:
    return v.isoformat() if isinstance(v, datetime) else (str(v) if v else None)


def montar_volume(linhas: list[dict[str, Any]], nomes: dict[int, str]) -> list[dict[str, Any]]:
    tipos: dict[int, dict[str, Any]] = {}
    for r in linhas:
        tid = int(r["event_type_id"])
        t = tipos.setdefault(tid, {"id": tid, "nome": nomes.get(tid, ""), "eventos": 0, "ultimo": None, "por_hora": {}})
        t["eventos"] += int(r["eventos"] or 0)
        t["por_hora"][r["hora"]] = int(r["eventos"] or 0)
        if r.get("ultimo") and (t["ultimo"] is None or r["ultimo"] > t["ultimo"]):
            t["ultimo"] = r["ultimo"]
    agora = datetime.now(timezone.utc)
    saida = []
    for t in tipos.values():
        t["horas_sem_evento"] = round((agora - t["ultimo"]).total_seconds() / 3600, 1) if t["ultimo"] else None
        t["ultimo"] = _iso(t["ultimo"])
        saida.append(t)
    return sorted(saida, key=lambda t: -t["eventos"])


def montar_sequencia(linhas: list[dict[str, Any]]) -> dict[str, Any]:
    faixas = {"0": 0, "1": 0, "2": 0, "3": 0, "4+": 0}
    sem, so_um, rajada = [], [], []
    tempo_ate_primeiro: list[float] = []
    for r in linhas:
        n = int(r["microstatus"] or 0)
        faixas["4+" if n >= 4 else str(n)] += 1
        tempos = [t for t in (r.get("tempos") or []) if isinstance(t, datetime)]
        item = {"contact_id": r["contact_id"], "faturado_em": _iso(r["faturado_em"]),
                "faturados": int(r["faturados"] or 0), "microstatus": n, "tempos": [_iso(t) for t in tempos]}
        if n == 0:
            sem.append(item)
        elif n == 1:
            so_um.append(item)
        if tempos:
            tempo_ate_primeiro.append((tempos[0] - r["faturado_em"]).total_seconds() / 3600)
        if n >= 2 and tempos and (tempos[-1] - tempos[0]).total_seconds() <= _RAJADA_MIN * 60:
            rajada.append(item)
    tempo_ate_primeiro.sort()
    mediana = tempo_ate_primeiro[len(tempo_ate_primeiro) // 2] if tempo_ate_primeiro else None
    ordem = lambda lst: sorted(lst, key=lambda i: i["faturado_em"] or "", reverse=True)[:_LIMITE_LISTA]  # noqa: E731
    return {
        "clientes_faturados": len(linhas),
        "faixas": faixas,
        "rajada": len(rajada),
        "rajada_minutos": _RAJADA_MIN,
        "horas_ate_primeiro_mediana": round(mediana, 1) if mediana is not None else None,
        "sem_microstatus": ordem(sem),
        "so_um_microstatus": ordem(so_um),
        "em_rajada": ordem(rajada),
    }


@router.get("/monitor")
async def monitor(
    request: Request,
    dias: int = Query(default=7, ge=1, le=30),
    espera: int = Query(default=5, ge=1, le=20),
    prazo: int = Query(default=15, ge=1, le=30),
) -> dict[str, Any]:
    _admin(request)
    nomes, fonte_nomes = await run_in_threadpool(_nomes_eventos)
    volume = await run_in_threadpool(_volume, dias)
    sequencia = await run_in_threadpool(_sequencia, dias, espera, prazo)
    return {
        "dias": dias, "espera": espera, "prazo": prazo,
        "faturado_id": FATURADO, "microstatus_id": MICROSTATUS,
        "fonte_nomes": fonte_nomes,
        "tipos": montar_volume(volume, nomes),
        "sequencia": montar_sequencia(sequencia),
        "gerado_em": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
