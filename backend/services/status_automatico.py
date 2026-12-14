"""Status automático do calendário: quando a Emarsys mostra envios da campanha
ligada ao evento (campo "Campanha Emarsys", nome exato ou ID), o status passa
sozinho para "Finalizada". Evento marcado como Omni: vale o envio do template
(nome exato) na Omnichat.

Roda em segundo plano a cada STATUS_AUTO_INTERVALO_MIN minutos (padrão 30; 0
desliga). Só mexe em eventos com status Planejada, Briefing Enviado, Programada
ou vazio, com data até hoje e no máximo STATUS_AUTO_DIAS dias atrás. Cancelada e
Finalizada nunca são alteradas. A alteração fica registrada em atualizado_por.
"""

from __future__ import annotations

import logging
import os
import threading
import time
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from google.cloud import bigquery

_log = logging.getLogger(__name__)

INTERVALO_MIN = int(os.getenv("STATUS_AUTO_INTERVALO_MIN", "30") or 0)
DIAS = int(os.getenv("STATUS_AUTO_DIAS", "45") or 45)
STATUS_ABERTOS = ("", "planejada", "briefing enviado", "programada")
FINAL = "Finalizada"
USUARIO = "automatico (envio na Emarsys/Omni)"
_TZ = ZoneInfo("America/Sao_Paulo")
_estado: dict[str, Any] = {"iniciado": False, "ultima": None, "ultimo_erro": None, "finalizadas": 0}


def _chave(valor: str) -> str:
    return (valor or "").strip().lower()


def _candidatos(hoje: date) -> list[dict[str, Any]]:
    from backend.services import calendario

    limite = hoje - timedelta(days=DIAS)
    saida = []
    for ev in calendario.listar():
        if not _chave(ev.get("emarsys", "")) or _chave(ev.get("status", "")) not in STATUS_ABERTOS:
            continue
        try:
            d = date.fromisoformat(ev["data"][:10])
        except ValueError:
            continue
        if limite <= d <= hoje:
            saida.append({**ev, "_data": d})
    return saida


def _envios_por_chave(chaves: list[str], desde: date) -> dict[str, date]:
    """{nome em minúsculas ou ID: último dia com envio} das campanhas de e-mail e SMS."""
    from backend.event_sources import run_bigquery_records
    from backend.routes import open_data as od

    p = od._quote_identifier(od.EMARSYS_OPEN_DATA_PROJECT_ID)
    ds = od._quote_identifier(od.EMARSYS_OPEN_DATA_DATASET)
    t = {k: od._quote_identifier(getattr(od, f"EMARSYS_OPEN_DATA_{k}_TABLE"))
         for k in ("EMAIL_CAMPAIGNS", "EMAIL_SENDS", "SMS_CAMPAIGNS", "SMS_SENDS")}
    sql = f"""
WITH alvos AS (SELECT DISTINCT x AS chave FROM UNNEST(@chaves) x),
camp AS (
  SELECT DISTINCT CAST(id AS STRING) AS campaign_id, 'email' AS canal, LOWER(TRIM(name)) AS nome
  FROM `{p}.{ds}.{t['EMAIL_CAMPAIGNS']}`
  WHERE partitiontime >= TIMESTAMP(DATE_SUB(@desde, INTERVAL 60 DAY)) AND id IS NOT NULL
    AND (LOWER(TRIM(name)) IN (SELECT chave FROM alvos) OR CAST(id AS STRING) IN (SELECT chave FROM alvos))
  UNION ALL
  SELECT DISTINCT CAST(campaign_id AS STRING), 'sms', LOWER(TRIM(name))
  FROM `{p}.{ds}.{t['SMS_CAMPAIGNS']}`
  WHERE partitiontime >= TIMESTAMP(DATE_SUB(@desde, INTERVAL 60 DAY)) AND campaign_id IS NOT NULL
    AND (LOWER(TRIM(name)) IN (SELECT chave FROM alvos) OR CAST(campaign_id AS STRING) IN (SELECT chave FROM alvos))
),
envios AS (
  SELECT CAST(campaign_id AS STRING) AS campaign_id, 'email' AS canal, MAX(DATE(partitiontime)) AS ultimo
  FROM `{p}.{ds}.{t['EMAIL_SENDS']}`
  WHERE DATE(partitiontime) >= @desde
    AND CAST(campaign_id AS STRING) IN (SELECT campaign_id FROM camp WHERE canal = 'email')
  GROUP BY 1
  UNION ALL
  SELECT CAST(campaign_id AS STRING), 'sms', MAX(DATE(partitiontime))
  FROM `{p}.{ds}.{t['SMS_SENDS']}`
  WHERE DATE(partitiontime) >= @desde
    AND CAST(campaign_id AS STRING) IN (SELECT campaign_id FROM camp WHERE canal = 'sms')
  GROUP BY 1
)
SELECT c.campaign_id, c.nome, e.ultimo
FROM camp c JOIN envios e USING (campaign_id, canal)
""".strip()
    linhas = run_bigquery_records(
        sql, od.EMARSYS_OPEN_DATA_PROJECT_ID, location=od.EMARSYS_OPEN_DATA_LOCATION or None, timeout=90,
        params=[bigquery.ArrayQueryParameter("chaves", "STRING", chaves),
                bigquery.ScalarQueryParameter("desde", "DATE", desde.isoformat())],
    )
    ultimo: dict[str, date] = {}
    for r in linhas:
        dia = r.get("ultimo")
        if not isinstance(dia, date):
            continue
        for k in (str(r.get("campaign_id") or ""), str(r.get("nome") or "")):
            if k and (k not in ultimo or dia > ultimo[k]):
                ultimo[k] = dia
    return ultimo


def _envios_omni(chaves: list[str], desde: date) -> dict[str, date]:
    """{template em minúsculas: último dia com envio} das campanhas da Omnichat."""
    from backend.services import campanha_omni

    return campanha_omni.ultimos_envios(chaves, desde)


def rodar() -> int:
    """Uma rodada: devolve quantos eventos foram finalizados."""
    from backend.services import calendario

    hoje = datetime.now(_TZ).date()
    eventos = _candidatos(hoje)
    if not eventos:
        return 0
    desde = min(e["_data"] for e in eventos) - timedelta(days=1)
    omni = [e for e in eventos if _chave(e.get("omni", "")) == "sim"]
    emarsys = [e for e in eventos if _chave(e.get("omni", "")) != "sim"]
    ids: list[str] = []
    for grupo, buscar in ((emarsys, _envios_por_chave), (omni, _envios_omni)):
        if not grupo:
            continue
        try:
            envios = buscar(sorted({_chave(e["emarsys"]) for e in grupo}), desde)
        except Exception:  # noqa: BLE001 - uma fonte fora do ar não trava a outra
            _log.exception("status automatico: falha ao buscar envios (%s)", buscar.__name__)
            continue
        # Envio a partir da véspera da data do evento (o fuso da partição pode adiantar um dia).
        ids += [e["id"] for e in grupo
                if envios.get(_chave(e["emarsys"])) and envios[_chave(e["emarsys"])] >= e["_data"] - timedelta(days=1)]
    if ids:
        calendario.finalizar_automatico(ids, FINAL, list(STATUS_ABERTOS), USUARIO)
        _log.info("status automatico: %s campanha(s) finalizada(s)", len(ids))
    return len(ids)


def _loop() -> None:
    time.sleep(120)  # deixa o servidor subir antes da primeira rodada
    while True:
        try:
            _estado["finalizadas"] += rodar()
            _estado["ultimo_erro"] = None
        except Exception as exc:  # noqa: BLE001
            _estado["ultimo_erro"] = str(exc)[:300]
            _log.exception("Falha no status automatico do calendario")
        _estado["ultima"] = datetime.now(_TZ).isoformat(timespec="seconds")
        time.sleep(INTERVALO_MIN * 60)


def iniciar() -> None:
    if _estado["iniciado"] or INTERVALO_MIN <= 0:
        return
    _estado["iniciado"] = True
    threading.Thread(target=_loop, name="status-automatico", daemon=True).start()
