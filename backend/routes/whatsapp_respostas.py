"""Respostas dos clientes às campanhas de WhatsApp nativo (ver services/whatsapp_respostas.py).

- POST /api/publico/sinch/whatsapp: webhook da Sinch (sem login; confere a
  assinatura com SINCH_WEBHOOK_SECRET, o mesmo segredo cadastrado no webhook).
- GET /api/whatsapp-respostas/resumo: tela Adm > Respostas de WhatsApp (só admin).

A campanha de cada resposta é a última campanha de WhatsApp nativo que o contato
recebeu nos JANELA_DIAS dias antes de responder (envios do Open Data). O contato
vem do telefone, pela mesma ponte telefone <-> contato da apuração da Omni.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Body, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from google.cloud import bigquery
from starlette.concurrency import run_in_threadpool

from backend.services import whatsapp_auto as wa
from backend.services import whatsapp_respostas as wr
from backend.services.agente_planilha import PlanilhaErroBQ

log = logging.getLogger(__name__)

webhook_router = APIRouter(prefix="/api/publico/sinch", tags=["publico"])
router = APIRouter(prefix="/api/whatsapp-respostas", tags=["whatsapp-respostas"])

APP_ID_PADRAO = "01K369QSHCDJNCNP04TX24PG38"  # app "iplace" da Sinch (região EUA)
JANELA_DIAS = 7
MAX_DIAS = 93
_TZ = "America/Sao_Paulo"
_CACHE_TTL_S = 5 * 60
_cache: dict[tuple[str, str], tuple[float, dict[str, Any]]] = {}
_lock = threading.Lock()


def _segredo() -> str:
    return os.getenv("SINCH_WEBHOOK_SECRET", "").strip()


@webhook_router.post("/whatsapp")
async def receber_webhook(request: Request, tarefas: BackgroundTasks):
    segredo = _segredo()
    if not segredo:
        return JSONResponse({"detail": "Webhook ainda não configurado (SINCH_WEBHOOK_SECRET)."}, status_code=503)
    corpo = await request.body()
    try:
        wr.conferir_assinatura(corpo, request.headers, segredo)
    except wr.AssinaturaInvalida as exc:
        log.warning("webhook sinch: %s", exc)
        return JSONResponse({"detail": "Assinatura inválida."}, status_code=401)
    try:
        evento = json.loads(corpo or b"{}")
    except ValueError:
        return JSONResponse({"detail": "JSON inválido."}, status_code=400)

    app_id = os.getenv("SINCH_APP_ID", APP_ID_PADRAO).strip()
    if app_id and evento.get("app_id") and evento["app_id"] != app_id:
        return {"ok": True, "ignorado": "outro app"}  # 200: não faz sentido a Sinch reenviar
    linha = wr.extrair(evento)
    if linha is None:
        return {"ok": True, "ignorado": "não é mensagem recebida de WhatsApp"}
    try:
        await run_in_threadpool(wr.gravar, linha)
    except PlanilhaErroBQ as exc:
        log.error("webhook sinch: não gravou %s: %s", linha["message_id"], exc)
        return JSONResponse({"detail": "Falha ao gravar; tente de novo."}, status_code=500)
    # resposta automática / descadastro: depois do 200, para a Sinch não esperar
    tarefas.add_task(wa.processar, linha, linha.get("identity") or linha["telefone"])
    return {"ok": True}


# --- Resumo (Adm) ------------------------------------------------------------------

def _admin(request: Request) -> None:
    user = getattr(request.state, "auth_user", None)
    if user is None:
        raise HTTPException(status_code=401, detail="Nao autenticado")
    if getattr(user, "role", None) != "admin":
        raise HTTPException(status_code=403, detail="Apenas administradores podem executar esta acao")


# Quando a mesma mensagem tem mais de uma ação (ex.: descadastro pendente + respondida), mostra a mais importante.
_PRIORIDADE_ACAO = ("respondido", "descadastrado", "erro", "descadastro_pendente", "pulado")
_ORDEM_ACAO_SQL = "CASE acao " + " ".join(f"WHEN '{a}' THEN {i}" for i, a in enumerate(_PRIORIDADE_ACAO)) + " ELSE 9 END"


def _prioridade(acao: Any) -> int:
    return _PRIORIDADE_ACAO.index(acao) if acao in _PRIORIDADE_ACAO else 9


def _completar_acoes(respostas: list[dict[str, Any]]) -> None:
    """O BigQuery às vezes perde a gravação da ação; o registro local (últimas 300) completa."""
    try:
        locais: dict[str, dict[str, Any]] = {}
        for a in wa.ultimas_acoes(300):
            atual = locais.get(a.get("message_id") or "")
            if atual is None or _prioridade(a["acao"]) < _prioridade(atual["acao"]):
                locais[a.get("message_id") or ""] = a
    except Exception as exc:  # noqa: BLE001
        log.warning("respostas whatsapp: sem o registro local de ações: %s", exc)
        return
    for r in respostas:
        a = locais.get(r.get("message_id") or "")
        if a and _prioridade(a["acao"]) < _prioridade(r.get("acao")):
            r.update(acao=a["acao"], acao_em=a["momento"], acao_detalhe=a.get("detalhe"))


def _respostas(ini: date, fim: date) -> list[dict[str, Any]]:
    from backend.event_sources import run_bigquery_records
    from backend.routes import open_data as od
    from backend.services.omni_campanhas import tabela

    wr.garantir_tabelas()
    wa.garantir_tabela_acoes()
    sql = f"""
WITH r AS (
  SELECT * FROM `{tabela(wr.TABELA)}`
  WHERE DATE(recebido_em, '{_TZ}') BETWEEN @ini AND @fim
  QUALIFY ROW_NUMBER() OVER (PARTITION BY message_id ORDER BY gravado_em) = 1
),
t AS (
  SELECT message_id, ANY_VALUE(texto) AS texto FROM `{tabela(wr.TABELA_TEXTO)}`
  WHERE DATE(recebido_em, '{_TZ}') BETWEEN @ini AND @fim
  GROUP BY message_id
),
p AS (
  SELECT phone, ARRAY_AGG(DISTINCT contact_id IGNORE NULLS LIMIT 5) AS contact_ids
  FROM {od._ponte_emarsys_sql()}
  GROUP BY phone
),
a AS (
  SELECT message_id, acao, momento AS acao_em, detalhe AS acao_detalhe
  FROM `{tabela(wa.TABELA_ACOES)}`
  WHERE DATE(momento, '{_TZ}') BETWEEN @ini AND DATE_ADD(@fim, INTERVAL 1 DAY)
  QUALIFY ROW_NUMBER() OVER (PARTITION BY message_id ORDER BY {_ORDEM_ACAO_SQL}, momento DESC) = 1
)
SELECT r.message_id, r.recebido_em, r.telefone, r.tipo, r.categoria, t.texto, p.contact_ids,
       a.acao, a.acao_em, a.acao_detalhe
FROM r LEFT JOIN t USING (message_id) LEFT JOIN p ON p.phone = r.telefone LEFT JOIN a USING (message_id)
ORDER BY r.recebido_em DESC
LIMIT 50000
"""
    return run_bigquery_records(
        sql, od.BASE_VENDAS_BQ_PROJECT, location=od.EMARSYS_OPEN_DATA_LOCATION or None, timeout=120,
        params=[bigquery.ScalarQueryParameter("ini", "DATE", ini.isoformat()),
                bigquery.ScalarQueryParameter("fim", "DATE", fim.isoformat())],
    )


def _ultima_recebida() -> dict[str, Any]:
    from backend.event_sources import run_bigquery_records
    from backend.routes import open_data as od
    from backend.services.omni_campanhas import tabela

    sql = f"""SELECT MAX(recebido_em) AS ultima,
                     COUNT(DISTINCT IF(recebido_em >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 24 HOUR),
                                       message_id, NULL)) AS ultimas_24h
              FROM `{tabela(wr.TABELA)}`"""
    linhas = run_bigquery_records(sql, od.BASE_VENDAS_BQ_PROJECT,
                                  location=od.EMARSYS_OPEN_DATA_LOCATION or None, timeout=60)
    return linhas[0] if linhas else {}


def _od(nome: str) -> str:
    from backend.routes import open_data as od
    return f"`{od.EMARSYS_OPEN_DATA_PROJECT_ID}.{od.EMARSYS_OPEN_DATA_DATASET}.{nome}_1091660394`"


_NOMES_SQL = """nomes AS (
  SELECT message_id, name FROM {msgs}
  WHERE UPPER(channel) = 'WHATSAPP'
  QUALIFY ROW_NUMBER() OVER (PARTITION BY message_id ORDER BY event_time DESC, loaded_at DESC) = 1
)"""


def _envios_dos_contatos(ids: list[int], ini: date, fim: date) -> list[dict[str, Any]]:
    """Envios de WhatsApp nativo para quem respondeu, de JANELA_DIAS antes do período até o fim."""
    if not ids:
        return []
    from backend.event_sources import run_bigquery_records
    from backend.routes import open_data as od

    sql = f"""
WITH {_NOMES_SQL.format(msgs=_od('conversation_messages'))}
SELECT CAST(s.contact_id AS STRING) AS contact_id, s.event_time, CAST(s.message_id AS STRING) AS message_id, n.name
FROM {_od('conversation_sends')} s LEFT JOIN nomes n USING (message_id)
WHERE s.contact_id IN UNNEST(@ids)
  AND DATE(s.event_time, '{_TZ}') BETWEEN DATE_SUB(@ini, INTERVAL {JANELA_DIAS} DAY) AND @fim
"""
    return run_bigquery_records(
        sql, od.EMARSYS_OPEN_DATA_PROJECT_ID, location=od.EMARSYS_OPEN_DATA_LOCATION or None, timeout=120,
        params=[bigquery.ArrayQueryParameter("ids", "INT64", ids),
                bigquery.ScalarQueryParameter("ini", "DATE", ini.isoformat()),
                bigquery.ScalarQueryParameter("fim", "DATE", fim.isoformat())],
    )


def _envios_por_campanha(ini: date, fim: date) -> list[dict[str, Any]]:
    """Total de contatos que receberam cada campanha (para a taxa de resposta)."""
    from backend.event_sources import run_bigquery_records
    from backend.routes import open_data as od

    sql = f"""
WITH {_NOMES_SQL.format(msgs=_od('conversation_messages'))}
SELECT COALESCE(n.name, CONCAT('Mensagem ', CAST(s.message_id AS STRING))) AS campanha,
       COUNT(DISTINCT s.contact_id) AS enviados,
       MIN(DATE(s.event_time, '{_TZ}')) AS primeiro_envio,
       MAX(DATE(s.event_time, '{_TZ}')) AS ultimo_envio
FROM {_od('conversation_sends')} s LEFT JOIN nomes n USING (message_id)
WHERE DATE(s.event_time, '{_TZ}') BETWEEN DATE_SUB(@ini, INTERVAL {JANELA_DIAS} DAY) AND @fim
GROUP BY campanha
"""
    return run_bigquery_records(
        sql, od.EMARSYS_OPEN_DATA_PROJECT_ID, location=od.EMARSYS_OPEN_DATA_LOCATION or None, timeout=120,
        params=[bigquery.ScalarQueryParameter("ini", "DATE", ini.isoformat()),
                bigquery.ScalarQueryParameter("fim", "DATE", fim.isoformat())],
    )


def _ts(valor: Any) -> datetime | None:
    if isinstance(valor, datetime):
        return valor if valor.tzinfo else valor.replace(tzinfo=timezone.utc)
    try:
        return datetime.fromisoformat(str(valor).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None


def _dia(valor: Any) -> str | None:
    ts = _ts(valor)
    if ts is None:
        return None
    from zoneinfo import ZoneInfo
    return ts.astimezone(ZoneInfo(_TZ)).date().isoformat()


def montar(respostas: list[dict[str, Any]], envios: list[dict[str, Any]],
           totais: list[dict[str, Any]], ultimas: int = 100) -> dict[str, Any]:
    """Junta respostas, envios dos contatos e totais por campanha (sem BigQuery: testável)."""
    por_contato: dict[str, list[tuple[datetime, str]]] = defaultdict(list)
    for e in envios:
        ts = _ts(e.get("event_time"))
        if ts is not None:
            nome = e.get("name") or f"Mensagem {e.get('message_id')}"
            por_contato[str(e.get("contact_id"))].append((ts, nome))

    janela = timedelta(days=JANELA_DIAS)
    dias: dict[str, dict[str, Any]] = {}
    cats: dict[str, dict[str, Any]] = {}
    camps: dict[str, dict[str, Any]] = {}
    pessoas: set[str] = set()
    identificados: set[str] = set()
    itens = []
    for r in respostas:
        tel = str(r.get("telefone") or "")
        quando = _ts(r.get("recebido_em"))
        cat = r.get("categoria") or "outro"
        ids = [str(i) for i in (r.get("contact_ids") or [])]
        if ids:
            identificados.add(tel)
        campanha = None
        if quando is not None:
            candidatos = [(ts, nome) for i in ids for ts, nome in por_contato.get(i, ())
                          if quando - janela <= ts <= quando]
            if candidatos:
                campanha = max(candidatos)[1]
        pessoas.add(tel)
        dia = _dia(r.get("recebido_em")) or "?"
        d = dias.setdefault(dia, {"dia": dia, "respostas": 0, "pessoas": set()})
        d["respostas"] += 1
        d["pessoas"].add(tel)
        c = cats.setdefault(cat, {"categoria": cat, "respostas": 0, "pessoas": set()})
        c["respostas"] += 1
        c["pessoas"].add(tel)
        chave = campanha or ""
        cp = camps.setdefault(chave, {"respostas": 0, "pessoas": set(), "por_categoria": defaultdict(set)})
        cp["respostas"] += 1
        cp["pessoas"].add(tel)
        cp["por_categoria"][cat].add(tel)
        if len(itens) < ultimas:
            itens.append({
                "recebido_em": quando.isoformat() if quando else None,
                "telefone": wr.mascarar(tel),
                "tipo": r.get("tipo"),
                "categoria": cat,
                "texto": r.get("texto"),
                "campanha": campanha,
                "acao": r.get("acao"),
                "acao_em": _ts(r.get("acao_em")).isoformat() if _ts(r.get("acao_em")) else None,
                "acao_detalhe": r.get("acao_detalhe"),
            })

    enviados = {str(t.get("campanha")): t for t in totais}
    campanhas = []
    for nome, cp in camps.items():
        if not nome:
            continue
        tot = enviados.get(nome) or {}
        env = int(tot.get("enviados") or 0)
        responderam = len(cp["pessoas"])
        campanhas.append({
            "campanha": nome,
            "enviados": env,
            "primeiro_envio": str(tot.get("primeiro_envio") or "") or None,
            "respostas": cp["respostas"],
            "responderam": responderam,
            "taxa": round(responderam / env, 4) if env else None,
            **{f"pessoas_{k}": len(v) for k, v in cp["por_categoria"].items()},
        })
    campanhas.sort(key=lambda x: (-x["responderam"], x["campanha"]))
    sem = camps.get("")
    return {
        "total_respostas": len(respostas),
        "pessoas": len(pessoas),
        "pessoas_identificadas": len(identificados),
        "por_dia": sorted(({**d, "pessoas": len(d["pessoas"])} for d in dias.values()), key=lambda x: x["dia"]),
        "por_categoria": sorted(({**c, "pessoas": len(c["pessoas"])} for c in cats.values()),
                                key=lambda x: -x["respostas"]),
        "por_campanha": campanhas,
        "sem_campanha": {"respostas": sem["respostas"], "pessoas": len(sem["pessoas"])} if sem else
                        {"respostas": 0, "pessoas": 0},
        "ultimas": itens,
        "janela_dias": JANELA_DIAS,
        "dias_texto": wr.DIAS_TEXTO,
    }


def _calcular(ini: date, fim: date) -> dict[str, Any]:
    respostas = _respostas(ini, fim)
    _completar_acoes(respostas)
    ids = sorted({int(i) for r in respostas for i in (r.get("contact_ids") or []) if str(i).isdigit()})
    envios = _envios_dos_contatos(ids, ini, fim)
    totais = _envios_por_campanha(ini, fim) if respostas else []
    return montar(respostas, envios, totais)


@router.get("/resumo")
async def resumo(
    request: Request,
    inicio: str = Query(..., description="AAAA-MM-DD"),
    fim: str = Query(..., description="AAAA-MM-DD"),
):
    _admin(request)
    try:
        ini, fi = date.fromisoformat(inicio), date.fromisoformat(fim)
    except ValueError:
        raise HTTPException(status_code=400, detail="Datas inválidas (use AAAA-MM-DD).")
    if fi < ini:
        raise HTTPException(status_code=400, detail="A data final é antes da inicial.")
    if (fi - ini).days > MAX_DIAS:
        raise HTTPException(status_code=400, detail=f"Período máximo de {MAX_DIAS} dias.")

    chave = (ini.isoformat(), fi.isoformat())
    with _lock:
        guardado = _cache.get(chave)
    if guardado and time.monotonic() - guardado[0] < _CACHE_TTL_S:
        dados = guardado[1]
    else:
        try:
            dados = await run_in_threadpool(_calcular, ini, fi)
        except PlanilhaErroBQ as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        with _lock:
            _cache[chave] = (time.monotonic(), dados)

    try:
        status = await run_in_threadpool(_ultima_recebida)
    except Exception:  # noqa: BLE001 - o status é só informativo
        status = {}
    ultima = _ts(status.get("ultima"))
    return {
        **dados,
        "inicio": ini.isoformat(),
        "fim": fi.isoformat(),
        "configurado": bool(_segredo()),
        "ultima_recebida": ultima.isoformat() if ultima else None,
        "ultimas_24h": int(status.get("ultimas_24h") or 0),
    }


# --- Fase 2: resposta automática (configuração e acompanhamento) -------------------------

def _usuario(request: Request) -> str:
    user = getattr(request.state, "auth_user", None)
    return getattr(user, "username", "") or "?"


@router.get("/config")
async def ler_config(request: Request):
    _admin(request)
    cfg = await run_in_threadpool(wa.config)
    return {**cfg, "credenciais_ok": wa.credenciais_ok(), "padrao": wa.PADRAO}


@router.put("/config")
async def gravar_config(request: Request, corpo: dict = Body(...)):
    _admin(request)
    try:
        cfg = await run_in_threadpool(wa.salvar, corpo, _usuario(request))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {**cfg, "credenciais_ok": wa.credenciais_ok(), "padrao": wa.PADRAO}


def _acoes(ini: date, fim: date) -> dict[str, Any]:
    from backend.event_sources import run_bigquery_records
    from backend.routes import open_data as od
    from backend.services.omni_campanhas import tabela

    wa.garantir_tabela_acoes()
    t = f"`{tabela(wa.TABELA_ACOES)}`"
    params = [bigquery.ScalarQueryParameter("ini", "DATE", ini.isoformat()),
              bigquery.ScalarQueryParameter("fim", "DATE", fim.isoformat())]
    rodar = lambda sql: run_bigquery_records(sql, od.BASE_VENDAS_BQ_PROJECT,  # noqa: E731
                                             location=od.EMARSYS_OPEN_DATA_LOCATION or None, timeout=60, params=params)
    contagem = rodar(f"""
SELECT acao, IF(acao = 'pulado', detalhe, categoria) AS detalhe, COUNT(*) AS n
FROM {t} WHERE DATE(momento, '{_TZ}') BETWEEN @ini AND @fim AND acao != 'descadastro_resolvido'
GROUP BY 1, 2 ORDER BY n DESC""")
    erros = rodar(f"""
SELECT momento, detalhe FROM {t}
WHERE DATE(momento, '{_TZ}') BETWEEN @ini AND @fim AND acao = 'erro'
ORDER BY momento DESC LIMIT 5""")
    # Pendentes de qualquer data (até resolver), não só do período.
    pendentes = run_bigquery_records(f"""
SELECT telefone, MAX(momento) AS momento, ARRAY_AGG(detalhe ORDER BY momento DESC LIMIT 1)[OFFSET(0)] AS detalhe
FROM {t}
WHERE acao = 'descadastro_pendente'
  AND telefone NOT IN (SELECT telefone FROM {t} WHERE acao IN ('descadastrado', 'descadastro_resolvido')
                       AND telefone IS NOT NULL)
GROUP BY telefone ORDER BY momento DESC LIMIT 500""", od.BASE_VENDAS_BQ_PROJECT,
                                     location=od.EMARSYS_OPEN_DATA_LOCATION or None, timeout=60)
    iso = lambda v: v.isoformat() if isinstance(v, datetime) else v  # noqa: E731
    return {
        "contagem": [{"acao": c["acao"], "detalhe": c.get("detalhe"), "n": int(c["n"])} for c in contagem],
        "erros_recentes": [{"momento": iso(e["momento"]), "detalhe": e.get("detalhe")} for e in erros],
        "descadastros_pendentes": [{"telefone": p["telefone"], "momento": iso(p["momento"]), "detalhe": p.get("detalhe")}
                                   for p in pendentes],
    }


@router.get("/acoes")
async def acoes(request: Request, inicio: str = Query(...), fim: str = Query(...)):
    _admin(request)
    try:
        ini, fi = date.fromisoformat(inicio), date.fromisoformat(fim)
    except ValueError:
        raise HTTPException(status_code=400, detail="Datas inválidas (use AAAA-MM-DD).")
    try:
        return await run_in_threadpool(_acoes, ini, fi)
    except PlanilhaErroBQ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.get("/ultimas-acoes")
async def ultimas_acoes(request: Request):
    """Últimas ações da resposta automática, do disco do portal (não depende do BigQuery)."""
    _admin(request)
    return {"itens": await run_in_threadpool(wa.ultimas_acoes, 50)}


@router.post("/teste-envio")
async def teste_envio(request: Request, corpo: dict = Body(...)):
    _admin(request)
    try:
        return await run_in_threadpool(wa.testar_envio, str(corpo.get("telefone") or ""), _usuario(request))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/descadastro-resolvido")
async def descadastro_resolvido(request: Request, corpo: dict = Body(...)):
    """Marca um descadastro pendente como feito à mão na Emarsys (sai da lista)."""
    _admin(request)
    tel = wr.telefone(corpo.get("telefone"))
    if len(tel) < 10:
        raise HTTPException(status_code=400, detail="Telefone inválido.")
    linha = {"message_id": f"manual:{tel}:{int(time.time())}", "telefone": tel, "categoria": "descadastro"}
    await run_in_threadpool(wa._registrar, linha, "descadastro_resolvido", f"feito à mão por {_usuario(request)}")
    return {"ok": True}


# --- Consulta de conversa por telefone --------------------------------------------------------

MIN_FINAL = 4
MAX_CANDIDATOS = 20


def _variantes(tel: str) -> list[str]:
    """Telefone com e sem o nono dígito (a base às vezes guarda o celular antigo)."""
    saida = {tel}
    if len(tel) == 11 and tel[2] == "9":
        saida.add(tel[:2] + tel[3:])
    return sorted(saida)


def _candidatos(final: str, ini: date, fim: date) -> list[dict[str, Any]]:
    from backend.event_sources import run_bigquery_records
    from backend.routes import open_data as od
    from backend.services.omni_campanhas import tabela

    wr.garantir_tabelas()
    sql = f"""
SELECT TO_HEX(SHA256(telefone)) AS chave, telefone, COUNT(DISTINCT message_id) AS mensagens, MAX(recebido_em) AS ultima
FROM `{tabela(wr.TABELA)}`
WHERE DATE(recebido_em, '{_TZ}') BETWEEN @ini AND @fim AND ENDS_WITH(telefone, @final)
GROUP BY telefone ORDER BY ultima DESC LIMIT {MAX_CANDIDATOS + 1}
"""
    return run_bigquery_records(
        sql, od.BASE_VENDAS_BQ_PROJECT, location=od.EMARSYS_OPEN_DATA_LOCATION or None, timeout=60,
        params=[bigquery.ScalarQueryParameter("final", "STRING", final),
                bigquery.ScalarQueryParameter("ini", "DATE", ini.isoformat()),
                bigquery.ScalarQueryParameter("fim", "DATE", fim.isoformat())],
    )


def _mensagens_e_acoes(chave: str, ini: date, fim: date) -> list[dict[str, Any]]:
    """Mensagens do cliente, ações da resposta automática e o texto que mandamos (projeto base-vendas)."""
    from backend.event_sources import run_bigquery_records
    from backend.routes import open_data as od
    from backend.services.omni_campanhas import tabela

    wr.garantir_tabelas()
    wa.garantir_tabela_acoes()
    sql = f"""
WITH r AS (
  SELECT message_id, recebido_em, telefone, tipo, categoria FROM `{tabela(wr.TABELA)}`
  WHERE DATE(recebido_em, '{_TZ}') BETWEEN @ini AND @fim AND TO_HEX(SHA256(telefone)) = @chave
  QUALIFY ROW_NUMBER() OVER (PARTITION BY message_id ORDER BY gravado_em) = 1
),
a AS (
  SELECT message_id, momento, telefone, categoria, acao, detalhe FROM `{tabela(wa.TABELA_ACOES)}`
  WHERE DATE(momento, '{_TZ}') BETWEEN @ini AND DATE_ADD(@fim, INTERVAL 1 DAY) AND TO_HEX(SHA256(telefone)) = @chave
  QUALIFY ROW_NUMBER() OVER (PARTITION BY message_id, acao ORDER BY momento) = 1
),
t AS (
  SELECT message_id, ANY_VALUE(texto) AS texto FROM `{tabela(wr.TABELA_TEXTO)}`
  WHERE DATE(recebido_em, '{_TZ}') BETWEEN @ini AND DATE_ADD(@fim, INTERVAL 1 DAY)
  GROUP BY message_id
)
SELECT 'cliente' AS origem, r.message_id, r.recebido_em AS momento, r.telefone, r.tipo, r.categoria,
       CAST(NULL AS STRING) AS acao, CAST(NULL AS STRING) AS detalhe, t.texto
FROM r LEFT JOIN t USING (message_id)
UNION ALL
SELECT 'acao', a.message_id, a.momento, a.telefone, CAST(NULL AS STRING), a.categoria, a.acao, a.detalhe, t.texto
FROM a LEFT JOIN t ON t.message_id = CONCAT('{wa.PREFIXO_TEXTO_ENVIADO}', a.message_id)
"""
    return run_bigquery_records(
        sql, od.BASE_VENDAS_BQ_PROJECT, location=od.EMARSYS_OPEN_DATA_LOCATION or None, timeout=60,
        params=[bigquery.ScalarQueryParameter("chave", "STRING", chave),
                bigquery.ScalarQueryParameter("ini", "DATE", ini.isoformat()),
                bigquery.ScalarQueryParameter("fim", "DATE", fim.isoformat())],
    )


def _contatos_do_telefone(tel: str) -> list[int]:
    """contact_id da Emarsys: ponte da base + busca pelo celular na API (a ponte acha poucos)."""
    from backend.event_sources import run_bigquery_records
    from backend.routes import open_data as od

    ids: set[str] = set()
    try:
        linhas = run_bigquery_records(
            f"SELECT DISTINCT contact_id FROM {od._ponte_emarsys_sql()} WHERE phone IN UNNEST(@tels)",
            od.BASE_VENDAS_BQ_PROJECT, location=od.EMARSYS_OPEN_DATA_LOCATION or None, timeout=60,
            params=[bigquery.ArrayQueryParameter("tels", "STRING", _variantes(tel))],
        )
        ids |= {str(l.get("contact_id")) for l in linhas if l.get("contact_id")}
    except Exception as exc:  # noqa: BLE001
        log.warning("conversa whatsapp: ponte falhou: %s", exc)
    try:
        for v in _variantes(tel):
            ids |= set(wa._contatos_por_celular("55" + v))
    except Exception as exc:  # noqa: BLE001
        log.warning("conversa whatsapp: busca na Emarsys falhou: %s", exc)
    return sorted({int(i) for i in ids if str(i).isdigit()})


def _campanhas_do_contato(ids: list[int], ini: date, fim: date) -> list[dict[str, Any]]:
    """Disparos de WhatsApp nativo (Open Data) para os contatos, com entrega/leitura (por conversation_id)."""
    if not ids:
        return []
    from backend.event_sources import run_bigquery_records
    from backend.routes import open_data as od

    sql = f"""
WITH {_NOMES_SQL.format(msgs=_od('conversation_messages'))},
s AS (
  SELECT contact_id, message_id, event_time, conversation_id FROM {_od('conversation_sends')}
  WHERE contact_id IN UNNEST(@ids) AND DATE(event_time, '{_TZ}') BETWEEN @ini AND @fim
),
d AS (
  SELECT conversation_id, ARRAY_AGG(UPPER(CAST(status AS STRING)) ORDER BY event_time DESC LIMIT 1)[OFFSET(0)] AS status
  FROM {_od('conversation_deliveries')}
  WHERE conversation_id IN (SELECT conversation_id FROM s)
  GROUP BY conversation_id
),
o AS (
  SELECT DISTINCT conversation_id FROM {_od('conversation_opens')}
  WHERE conversation_id IN (SELECT conversation_id FROM s)
)
SELECT s.event_time AS momento, CAST(s.message_id AS STRING) AS message_id, n.name,
       IF(o.conversation_id IS NOT NULL, 'READ', d.status) AS status
FROM s LEFT JOIN nomes n USING (message_id) LEFT JOIN d USING (conversation_id) LEFT JOIN o USING (conversation_id)
"""
    params = [bigquery.ArrayQueryParameter("ids", "INT64", ids),
              bigquery.ScalarQueryParameter("ini", "DATE", ini.isoformat()),
              bigquery.ScalarQueryParameter("fim", "DATE", fim.isoformat())]
    try:
        return run_bigquery_records(sql, od.EMARSYS_OPEN_DATA_PROJECT_ID,
                                    location=od.EMARSYS_OPEN_DATA_LOCATION or None, timeout=90, params=params)
    except Exception as exc:  # noqa: BLE001 - sem status de entrega (coluna diferente), tenta só os envios
        log.warning("conversa whatsapp: envios com entrega falharam (%s); tentando sem", exc)
        sql = f"""
WITH {_NOMES_SQL.format(msgs=_od('conversation_messages'))}
SELECT s.event_time AS momento, CAST(s.message_id AS STRING) AS message_id, n.name, CAST(NULL AS STRING) AS status
FROM {_od('conversation_sends')} s LEFT JOIN nomes n USING (message_id)
WHERE s.contact_id IN UNNEST(@ids) AND DATE(s.event_time, '{_TZ}') BETWEEN @ini AND @fim
"""
        return run_bigquery_records(sql, od.EMARSYS_OPEN_DATA_PROJECT_ID,
                                    location=od.EMARSYS_OPEN_DATA_LOCATION or None, timeout=90, params=params)


def montar_conversa(linhas: list[dict[str, Any]], campanhas: list[dict[str, Any]],
                    locais: list[dict[str, Any]], respostas_cfg: dict[str, Any]) -> list[dict[str, Any]]:
    """Linha do tempo da conversa (sem BigQuery: testável). Tipos: cliente, auto, campanha, aviso."""
    itens: list[dict[str, Any]] = []
    ids_cliente = {l["message_id"] for l in linhas if l.get("origem") == "cliente"}
    com_acao = {l["message_id"] for l in linhas if l.get("origem") == "acao"}
    # O BigQuery às vezes perde a ação; o registro local (por id da mensagem) completa.
    extras = [dict(a, origem="acao") for a in locais
              if a.get("message_id") in ids_cliente and a.get("message_id") not in com_acao]
    for l in list(linhas) + extras:
        quando = _ts(l.get("momento"))
        base = {"momento": quando.isoformat() if quando else None}
        if l.get("origem") == "cliente":
            itens.append({**base, "tipo": "cliente", "texto": l.get("texto"), "formato": l.get("tipo"),
                          "categoria": l.get("categoria")})
            continue
        acao = l.get("acao")
        if acao in ("respondido", "teste"):
            texto = l.get("texto")
            aproximado = False
            if not texto and acao == "respondido":
                grupo = str(l.get("detalhe") or "")
                texto = str((respostas_cfg.get("respostas") or {}).get(grupo, {}).get("texto") or "")
                for link in ("link_atendimento", "link_site"):
                    texto = texto.replace("{" + link + "}", str(respostas_cfg.get(link) or "").strip())
                aproximado = bool(texto)
            itens.append({**base, "tipo": "auto", "texto": texto or None, "aproximado": aproximado,
                          "teste": acao == "teste"})
        else:
            itens.append({**base, "tipo": "aviso", "acao": acao, "detalhe": l.get("detalhe")})
    for c in campanhas:
        quando = _ts(c.get("momento"))
        itens.append({"momento": quando.isoformat() if quando else None, "tipo": "campanha",
                      "nome": c.get("name") or f"Mensagem {c.get('message_id')}", "status": c.get("status")})
    ordem = {"campanha": 0, "cliente": 1, "aviso": 2, "auto": 3}
    itens.sort(key=lambda i: (i["momento"] or "", ordem.get(i["tipo"], 9)))
    return itens


@router.get("/conversa")
async def conversa(
    request: Request,
    final: str = Query("", description="final do telefone (4 dígitos ou mais) ou o número todo"),
    chave: str = Query("", description="telefone escolhido na lista de candidatos"),
    dias: int = Query(30, ge=1, le=MAX_DIAS),
):
    """Conversa de um telefone: o que o cliente mandou, o que respondemos e as campanhas recebidas."""
    _admin(request)
    import hashlib

    fim = datetime.now(timezone.utc).date()
    ini = fim - timedelta(days=dias)
    digitos = "".join(c for c in final if c.isdigit())
    if not chave:
        if len(digitos) < MIN_FINAL:
            raise HTTPException(status_code=400, detail=f"Digite pelo menos {MIN_FINAL} dígitos do final do telefone.")
        if len(digitos) >= 10:
            chave = hashlib.sha256(wr.telefone(digitos).encode()).hexdigest()
        else:
            try:
                cands = await run_in_threadpool(_candidatos, digitos, ini, fim)
            except Exception as exc:  # noqa: BLE001
                raise HTTPException(status_code=502, detail=f"Falha na consulta: {exc}") from exc
            if not cands:
                return {"candidatos": [], "itens": None}
            if len(cands) > 1:
                return {"candidatos": [{"chave": c["chave"], "telefone": wr.mascarar(c["telefone"]),
                                        "mensagens": int(c.get("mensagens") or 0),
                                        "ultima": _ts(c.get("ultima")).isoformat() if _ts(c.get("ultima")) else None}
                                       for c in cands[:MAX_CANDIDATOS]],
                        "mais": len(cands) > MAX_CANDIDATOS, "itens": None}
            chave = cands[0]["chave"]
    chave = chave.strip().lower()
    if len(chave) != 64 or any(c not in "0123456789abcdef" for c in chave):
        raise HTTPException(status_code=400, detail="Telefone inválido.")
    try:
        linhas = await run_in_threadpool(_mensagens_e_acoes, chave, ini, fim)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Falha na consulta: {exc}") from exc
    tel = next((str(l.get("telefone")) for l in linhas if l.get("telefone")), "")
    if not tel and len(digitos) >= 10:
        tel = wr.telefone(digitos)
    campanhas: list[dict[str, Any]] = []
    aviso_campanhas = None
    if tel:
        ids = await run_in_threadpool(_contatos_do_telefone, tel)
        if not ids:
            aviso_campanhas = "Não achei esse telefone na base da Emarsys, então as campanhas recebidas não aparecem."
        else:
            try:
                campanhas = await run_in_threadpool(_campanhas_do_contato, ids, ini, fim)
            except Exception as exc:  # noqa: BLE001
                aviso_campanhas = f"Não consegui ler as campanhas no Open Data: {exc}"
    try:
        locais = await run_in_threadpool(wa.ultimas_acoes, 300)
    except Exception:  # noqa: BLE001
        locais = []
    cfg = await run_in_threadpool(wa.config)
    return {
        "candidatos": None,
        "telefone": wr.mascarar(tel) if tel else None,
        "dias": dias,
        "dias_texto": wr.DIAS_TEXTO,
        "aviso_campanhas": aviso_campanhas,
        "itens": montar_conversa(linhas, campanhas, locais, cfg),
    }
