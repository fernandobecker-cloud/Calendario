"""Monitor de eventos externos da Emarsys (Adm > Monitor de eventos). Só admin.

Fonte: tabela `external_events_<conta>` do Open Data. Ela guarda só QUE o evento
chegou (contato, tipo, hora), não o conteúdo (qual status da transportadora).
Por isso a checagem do Microstatus usa a sequência do pedido: quem recebeu
"Faturado" deveria receber depois eventos de "Microstatus" (transporte). Como a
tabela não tem número do pedido, a conta é por contato (aproximação: um cliente
com dois pedidos no período conta uma vez, a partir do primeiro Faturado).
"""

from __future__ import annotations

import logging
import os
import time
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from google.cloud import bigquery
from starlette.concurrency import run_in_threadpool

from backend.event_sources import run_bigquery_records
from backend.routes import open_data as od

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/eventos-externos", tags=["eventos-externos"])

TABELA = os.getenv("EMARSYS_OPEN_DATA_EXTERNAL_EVENTS_TABLE", "external_events_1091660394").strip()
FATURADO = int(os.getenv("EVENTO_FATURADO_ID", "2653"))
MICROSTATUS = int(os.getenv("EVENTO_MICROSTATUS_ID", "2652"))
_TZ = "America/Sao_Paulo"
_LIMITE_LISTA = 200
# Rajada: todos os Microstatus do cliente chegaram dentro de poucos minutos (lote atrasado).
_RAJADA_MIN = 10

# Nomes da tela Eventos externos da Emarsys (dez/2026). A API, quando responde, completa com eventos novos.
_NOMES_PADRAO = {
    5354: 'Cancelamento_buyback',
    5310: 'hoje-pay-plus',
    5235: 'club_sustentacao',
    5234: 'club_extensao',
    5233: 'club_cobranca',
    5232: 'club_finalizacao',
    5231: 'clube_vencimento',
    5230: 'club_assinatura',
    4957: 'app_pedido_recebido',
    4866: 'Notifica_push',
    4674: 'at_cancelou_sem_confirmar',
    4642: 'at_lembrete',
    4641: 'at_cliente_confirmou',
    4640: 'at_confirmação_agendamento',
    4557: 'Codigo_abecs',
    4445: 'iplace-hoje-90d',
    4444: 'iplace-club-90d',
    4374: 'cartao_compra_cancelada',
    4333: 'lembrete-cartaoiplace',
    4332: 'lembrete-cdc',
    4322: 'lembrete-hojepay',
    4273: 'iplaceclub-ralizou-asinatura',
    4251: 'Venda_assistida_loja',
    4250: 'Venda_assistida_sac',
    4196: 'CRM Ads: Existing Lead',
    4195: 'CRM Ads: New Lead',
    4121: 'SMS 9700023 Autoresponder: Opt-out SMS',
    4119: 'Atualizacao_cadastro',
    4084: 'Agenda_atualizacao_loja',
    4063: 'exclusao_conta',
    4056: 'Agenda_Futura',
    4022: 'Hojepay_baixeapp',
    4021: 'Processo_concluido_buyback',
    4019: 'Pagamento_realizado_buyback',
    4018: 'Novo_valor_buyback',
    4017: 'Pagamento_confirmado_buyback',
    4015: 'Analise_andamento_buyback',
    4014: 'Produto_recebido_buyback',
    4013: 'Produto_transito_buyback',
    4012: 'Pedido_recebido_buyback',
    3975: 'contato_vendedor',
    3569: 'pedido_retire_cancelado',
    3544: 'quitou_iplaceclub',
    3543: 'quitou_iplacehoje',
    3517: 'at_pronto_retirada',
    3516: 'at_em_reparo',
    3515: 'at_aguardando_ret_cliente',
    3514: 'at_aguardando_peca',
    3431: 'pedido_retire_10dias',
    3430: 'pedido_retire_faturado',
    3429: 'pedido_retire_recebido',
    3428: 'pedido_retire_aprovado',
    3427: 'pedido_locacao_recebido',
    3426: 'pedido_locacao_faturado',
    3425: 'cartao_presente_locacao',
    3424: 'pedido_locacao_aprovado',
    3423: 'pedido_locacao_cancelado',
    3422: 'pedido_cancelado',
    3414: 'Buyback',
    3413: 'Lr-automatica-correios',
    3412: 'lr-automatica',
    3390: 'Cartao Presente',
    3384: 'test emarsys ticket 552100',
    3032: 'Token_sms',
    3031: 'Token_email',
    2865: 'Token',
    2657: 'Retirado em loja',
    2656: 'Recebido',
    2655: 'Aprovado',
    2654: 'Cancelado',
    2653: 'Faturado',
    2652: 'Microstatus',
    2283: 'Orçou item',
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
            nomes = {**_NOMES_PADRAO, **nomes}
            _cache_nomes.update(em=time.monotonic(), nomes=nomes)
            return nomes, "api"
    except Exception:  # noqa: BLE001 - sem API, usa a lista fixa
        pass
    return dict(_NOMES_PADRAO), "lista fixa"


_cache_usos: dict[int, tuple[float, list[dict[str, Any]] | None]] = {}


def ler_usos(dados: Any) -> list[dict[str, Any]]:
    """Resposta de /event/{id}/usages -> [{tipo, nome, status}]. O formato exato não está na
    documentação pública: aceita {"programs": [...], "emails": [...]} ou uma lista de objetos."""
    saida: list[dict[str, Any]] = []

    def item(obj: Any, tipo: str) -> None:
        if isinstance(obj, dict):
            nome = obj.get("name") or obj.get("title") or obj.get("program_name") or obj.get("email_name")
            if nome or obj.get("id"):
                saida.append({"tipo": str(obj.get("type") or tipo or ""),
                              "nome": str(nome or f"id {obj.get('id')}"),
                              "status": obj.get("status")})
        elif isinstance(obj, (str, int)) and str(obj):
            saida.append({"tipo": tipo, "nome": str(obj), "status": None})

    if isinstance(dados, dict):
        for chave, valor in dados.items():
            if isinstance(valor, list):
                for v in valor:
                    item(v, chave)
    elif isinstance(dados, list):
        for v in dados:
            item(v, "")
    return saida


def _usos_evento(evento_id: int) -> list[dict[str, Any]] | None:
    """Programas/e-mails que usam o evento (API da Emarsys, cache de 6 h; falha, 10 min). None = sem resposta."""
    guardado = _cache_usos.get(evento_id)
    if guardado and time.monotonic() - guardado[0] < (6 * 3600 if guardado[1] is not None else 600):
        return guardado[1]
    try:
        from backend.services.emarsys_client import EmarsysClient

        dados = EmarsysClient()._request("GET", f"/event/{evento_id}/usages").get("data")
        usos: list[dict[str, Any]] | None = None if dados is None else ler_usos(dados)
    except Exception as exc:  # noqa: BLE001 - sem permissão ou fora do ar: a coluna fica sem dado
        log.warning("eventos externos: usos do evento %s falharam: %s", evento_id, exc)
        usos = None
    _cache_usos[evento_id] = (time.monotonic(), usos)
    return usos


def _usos_eventos(ids: list[int]) -> dict[int, list[dict[str, Any]] | None]:
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=4) as pool:
        return dict(zip(ids, pool.map(_usos_evento, ids)))


def _tabela() -> str:
    return f"{od._quote_identifier(od.EMARSYS_OPEN_DATA_PROJECT_ID)}.{od._quote_identifier(od.EMARSYS_OPEN_DATA_DATASET)}.{od._quote_identifier(TABELA)}"


def _datas(ini: date, fim: date) -> list:
    return [bigquery.ScalarQueryParameter("ini", "DATE", ini.isoformat()),
            bigquery.ScalarQueryParameter("fim", "DATE", fim.isoformat())]


def _rodar(sql: str, params: list) -> list[dict[str, Any]]:
    return run_bigquery_records(sql, od.EMARSYS_OPEN_DATA_PROJECT_ID,
                                location=od.EMARSYS_OPEN_DATA_LOCATION or None, timeout=120, params=params)


def _volume(ini: date, fim: date) -> list[dict[str, Any]]:
    sql = f"""
SELECT
  event_type_id,
  FORMAT_TIMESTAMP('%Y-%m-%dT%H:00', event_time, '{_TZ}') AS hora,
  COUNT(*) AS eventos,
  COUNT(DISTINCT contact_id) AS contatos,
  MAX(event_time) AS ultimo
FROM `{_tabela()}`
WHERE partitiontime >= TIMESTAMP(DATE_SUB(@ini, INTERVAL 1 DAY))
  AND partitiontime < TIMESTAMP(DATE_ADD(@fim, INTERVAL 2 DAY))
  AND DATE(event_time, '{_TZ}') BETWEEN @ini AND @fim
GROUP BY 1, 2
"""
    return _rodar(sql, _datas(ini, fim))


def _sequencia(ini: date, fim: date, prazo: int) -> list[dict[str, Any]]:
    sql = f"""
WITH fat AS (
  SELECT CAST(contact_id AS STRING) AS contact_id, MIN(event_time) AS faturado_em, COUNT(*) AS faturados
  FROM `{_tabela()}`
  WHERE event_type_id = @faturado
    AND partitiontime >= TIMESTAMP(DATE_SUB(@ini, INTERVAL 1 DAY))
    AND partitiontime < TIMESTAMP(DATE_ADD(@fim, INTERVAL 2 DAY))
    AND DATE(event_time, '{_TZ}') BETWEEN @ini AND @fim
  GROUP BY 1
),
ms AS (
  SELECT CAST(contact_id AS STRING) AS contact_id, event_time
  FROM `{_tabela()}`
  WHERE event_type_id = @micro
    AND partitiontime >= TIMESTAMP(DATE_SUB(@ini, INTERVAL 1 DAY))
    AND partitiontime < TIMESTAMP(DATE_ADD(@fim, INTERVAL @prazo + 2 DAY))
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
        *_datas(ini, fim),
        bigquery.ScalarQueryParameter("prazo", "INT64", prazo),
    ])


CAMPANHA_MICRO = os.getenv("EVENTO_MICROSTATUS_CAMPANHA", "microstatus").strip().lower()
_FAIXAS_ATRASO = ["ate 15 min", "15 min a 2 h", "2 a 24 h", "1 a 3 dias", "mais de 3 dias", "sem e-mail"]


def _atraso(ini: date, fim: date) -> list[dict[str, Any]]:
    """Para cada Microstatus que chegou no período, o primeiro e-mail de Microstatus enviado ao contato
    (campanha com "microstatus" no nome) até 7 dias depois. Só eventos com pelo menos 1 dia,
    para dar tempo de o e-mail sair e entrar no Open Data."""
    t_sends = od._quote_identifier(od.EMARSYS_OPEN_DATA_EMAIL_SENDS_TABLE)
    t_camp = od._quote_identifier(od.EMARSYS_OPEN_DATA_EMAIL_CAMPAIGNS_TABLE)
    base = f"{od._quote_identifier(od.EMARSYS_OPEN_DATA_PROJECT_ID)}.{od._quote_identifier(od.EMARSYS_OPEN_DATA_DATASET)}"
    sql = f"""
WITH ev AS (
  SELECT CAST(contact_id AS STRING) AS contact_id, event_time
  FROM `{_tabela()}`
  WHERE event_type_id = @micro
    AND partitiontime >= TIMESTAMP(DATE_SUB(@ini, INTERVAL 1 DAY))
    AND partitiontime < TIMESTAMP(DATE_ADD(@fim, INTERVAL 2 DAY))
    AND DATE(event_time, '{_TZ}') BETWEEN @ini AND @fim
    AND event_time <= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 1 DAY)
),
camp AS (
  SELECT DISTINCT CAST(id AS STRING) AS campaign_id
  FROM `{base}.{t_camp}`
  WHERE partitiontime >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 400 DAY)
    AND id IS NOT NULL AND LOWER(name) LIKE CONCAT('%', @campanha, '%')
),
env AS (
  SELECT CAST(contact_id AS STRING) AS contact_id, event_time
  FROM `{base}.{t_sends}`
  WHERE partitiontime >= TIMESTAMP(DATE_SUB(@ini, INTERVAL 1 DAY))
    AND partitiontime < TIMESTAMP(DATE_ADD(@fim, INTERVAL 10 DAY))
    AND CAST(campaign_id AS STRING) IN (SELECT campaign_id FROM camp)
),
par AS (
  SELECT e.contact_id, e.event_time AS chegou_em, MIN(s.event_time) AS enviado_em
  FROM ev e
  LEFT JOIN env s
    ON s.contact_id = e.contact_id
   AND s.event_time >= TIMESTAMP_SUB(e.event_time, INTERVAL 5 MINUTE)
   AND s.event_time < TIMESTAMP_ADD(e.event_time, INTERVAL 7 DAY)
  GROUP BY 1, 2
)
SELECT contact_id, chegou_em, enviado_em,
       TIMESTAMP_DIFF(enviado_em, chegou_em, MINUTE) AS minutos
FROM par
"""
    return _rodar(sql, [
        bigquery.ScalarQueryParameter("micro", "INT64", MICROSTATUS),
        *_datas(ini, fim),
        bigquery.ScalarQueryParameter("campanha", "STRING", CAMPANHA_MICRO),
    ])


def _faixa_atraso(minutos: int | None) -> str:
    if minutos is None:
        return "sem e-mail"
    if minutos <= 15:
        return "ate 15 min"
    if minutos <= 120:
        return "15 min a 2 h"
    if minutos <= 1440:
        return "2 a 24 h"
    if minutos <= 4320:
        return "1 a 3 dias"
    return "mais de 3 dias"


def montar_atraso(linhas: list[dict[str, Any]]) -> dict[str, Any]:
    faixas = {f: 0 for f in _FAIXAS_ATRASO}
    minutos, atrasados, sem = [], [], []
    for r in linhas:
        m = r.get("minutos")
        m = int(m) if m is not None else None
        faixas[_faixa_atraso(m)] += 1
        item = {"contact_id": r["contact_id"], "chegou_em": _iso(r["chegou_em"]),
                "enviado_em": _iso(r.get("enviado_em")), "minutos": m}
        if m is None:
            sem.append(item)
        else:
            minutos.append(m)
            if m > 1440:
                atrasados.append(item)
    minutos.sort()
    ordem = lambda lst, k: sorted(lst, key=k, reverse=True)[:_LIMITE_LISTA]  # noqa: E731
    return {
        "eventos": len(linhas),
        "campanha": CAMPANHA_MICRO,
        "faixas": faixas,
        "mediana_min": minutos[len(minutos) // 2] if minutos else None,
        "p90_min": minutos[int(len(minutos) * 0.9)] if minutos else None,
        "atrasados": ordem(atrasados, lambda i: i["minutos"] or 0),
        "sem_email": ordem(sem, lambda i: i["chegou_em"] or ""),
    }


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


MAX_DIAS = 92
_ESPERA_AVISO = 5


@router.get("/monitor")
async def monitor(
    request: Request,
    inicio: date | None = Query(default=None),
    fim: date | None = Query(default=None),
    prazo: int = Query(default=15, ge=1, le=30),
) -> dict[str, Any]:
    _admin(request)
    hoje = datetime.now(ZoneInfo(_TZ)).date()
    fim = min(fim or hoje, hoje)
    inicio = inicio or fim - timedelta(days=6)
    if inicio > fim:
        raise HTTPException(status_code=422, detail="A data inicial e depois da final.")
    if (fim - inicio).days + 1 > MAX_DIAS:
        raise HTTPException(status_code=422, detail=f"Escolha no maximo {MAX_DIAS} dias.")
    nomes, fonte_nomes = await run_in_threadpool(_nomes_eventos)
    volume = await run_in_threadpool(_volume, inicio, fim)
    tipos = montar_volume(volume, nomes)
    usos = await run_in_threadpool(_usos_eventos, [t["id"] for t in tipos])
    for t in tipos:
        t["usos"] = usos.get(t["id"])
    sequencia = await run_in_threadpool(_sequencia, inicio, fim, prazo)
    try:
        atraso = montar_atraso(await run_in_threadpool(_atraso, inicio, fim))
    except HTTPException as exc:  # a parte de envio não derruba o resto da tela
        atraso = {"erro": str(exc.detail)}
    # Faturados dos últimos dias ainda podem receber Microstatus (o 1º leva ~3 dias): resultado parcial.
    dias_recentes = max(0, (fim - (hoje - timedelta(days=_ESPERA_AVISO))).days)
    return {
        "inicio": inicio.isoformat(), "fim": fim.isoformat(), "prazo": prazo,
        "inclui_hoje": fim == hoje,
        "dias_ainda_abertos": dias_recentes,
        "faturado_id": FATURADO, "microstatus_id": MICROSTATUS,
        "fonte_nomes": fonte_nomes,
        "tipos": tipos,
        "sequencia": montar_sequencia(sequencia),
        "atraso": atraso,
        "gerado_em": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }


# ---------------------------------------------------------------------------
# Consulta de um evento pelo número (ID): quando chegou, dia a dia, e as últimas
# ocorrências. Serve para testar eventos novos, que não aparecem fácil na lista.
MAX_DIAS_EVENTO = 366
_LIMITE_OCORRENCIAS = 100


def _evento(evento_id: int, ini: date, fim: date) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    filtro = f"""
FROM `{_tabela()}`
WHERE event_type_id = @evento
  AND partitiontime >= TIMESTAMP(DATE_SUB(@ini, INTERVAL 1 DAY))
  AND partitiontime < TIMESTAMP(DATE_ADD(@fim, INTERVAL 2 DAY))
  AND DATE(event_time, '{_TZ}') BETWEEN @ini AND @fim"""
    params = [*_datas(ini, fim), bigquery.ScalarQueryParameter("evento", "INT64", evento_id)]
    por_dia = _rodar(f"""
SELECT DATE(event_time, '{_TZ}') AS dia, COUNT(*) AS eventos, COUNT(DISTINCT contact_id) AS contatos,
       MIN(event_time) AS primeiro, MAX(event_time) AS ultimo
{filtro}
GROUP BY 1 ORDER BY 1""", params)
    ultimos = _rodar(f"""
SELECT CAST(contact_id AS STRING) AS contact_id, CAST(customer_id AS STRING) AS customer_id,
       event_time, loaded_at
{filtro}
ORDER BY event_time DESC
LIMIT {_LIMITE_OCORRENCIAS}""", params)
    return por_dia, ultimos


def montar_evento(por_dia: list[dict[str, Any]], ultimos: list[dict[str, Any]]) -> dict[str, Any]:
    dias = [
        {"dia": r["dia"].isoformat() if isinstance(r.get("dia"), date) else str(r.get("dia")),
         "eventos": int(r.get("eventos") or 0), "contatos": int(r.get("contatos") or 0),
         "primeiro": _iso(r.get("primeiro")), "ultimo": _iso(r.get("ultimo"))}
        for r in por_dia
    ]
    ocorrencias = []
    for r in ultimos:
        chegou, carregou = r.get("event_time"), r.get("loaded_at")
        atraso = None
        if isinstance(chegou, datetime) and isinstance(carregou, datetime):
            atraso = round((carregou - chegou).total_seconds() / 3600, 1)
        ocorrencias.append({"contact_id": r.get("contact_id"), "customer_id": r.get("customer_id"),
                            "chegou_em": _iso(chegou), "carregado_em": _iso(carregou), "horas_ate_open_data": atraso})
    return {
        "total": sum(d["eventos"] for d in dias),
        "dias_com_evento": len(dias),
        "primeiro": dias[0]["primeiro"] if dias else None,
        "ultimo": dias[-1]["ultimo"] if dias else None,
        "por_dia": dias,
        "ultimas_ocorrencias": ocorrencias,
        "limite_ocorrencias": _LIMITE_OCORRENCIAS,
    }


@router.get("/evento")
async def evento(
    request: Request,
    id: int = Query(..., ge=1, le=10_000_000),
    inicio: date | None = Query(default=None),
    fim: date | None = Query(default=None),
) -> dict[str, Any]:
    _admin(request)
    hoje = datetime.now(ZoneInfo(_TZ)).date()
    fim = min(fim or hoje, hoje)
    inicio = inicio or fim - timedelta(days=29)
    if inicio > fim:
        raise HTTPException(status_code=422, detail="A data inicial e depois da final.")
    if (fim - inicio).days + 1 > MAX_DIAS_EVENTO:
        raise HTTPException(status_code=422, detail=f"Escolha no maximo {MAX_DIAS_EVENTO} dias.")
    nomes, _ = await run_in_threadpool(_nomes_eventos)
    por_dia, ultimos = await run_in_threadpool(_evento, id, inicio, fim)
    return {"id": id, "nome": nomes.get(id, ""), "inicio": inicio.isoformat(), "fim": fim.isoformat(),
            **montar_evento(por_dia, ultimos)}


@router.get("/nomes")
async def nomes_eventos(request: Request) -> dict[str, Any]:
    """Lista {id, nome} dos eventos externos, para a busca por nome na tela."""
    _admin(request)
    nomes, fonte = await run_in_threadpool(_nomes_eventos)
    return {"fonte": fonte, "items": [{"id": i, "nome": n} for i, n in sorted(nomes.items())]}
