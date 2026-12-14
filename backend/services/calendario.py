"""Calendário de campanhas no BigQuery (tabela `calendario_eventos` no dataset do portal).

Até dez/2026 o calendário ficava na primeira aba da planilha Google (SPREADSHEET_ID).
Na primeira vez que a tabela é usada, ela é criada já com as campanhas da planilha,
num único load job: ou entra tudo, ou a tabela não é criada e a cópia é tentada de
novo na próxima chamada. A planilha não é alterada (fica como backup).

Gravação: inclusões por load job (sem streaming buffer, para que UPDATE/DELETE
funcionem na hora); edição e exclusão por DML.
"""

from __future__ import annotations

import logging
import threading
import time
import uuid
from datetime import date, datetime, timezone
from typing import Any

from dateutil import parser as date_parser
from google.api_core.exceptions import NotFound
from google.cloud import bigquery

from backend.services.agente_planilha import _DATASET, _PROJECT_ID, _cliente
from backend.services.importar_calendario import _norm

_log = logging.getLogger(__name__)

TABELA = "calendario_eventos"
_TIMEOUT_S = 60
_CACHE_TTL_S = 30

# campos editáveis do evento, na ordem da tabela
CAMPOS = ("campanha", "canal", "direcionamento", "status", "produto", "observacao", "horario", "publico", "emarsys", "omni")

_SCHEMA = [
    bigquery.SchemaField("id", "STRING", mode="REQUIRED"),
    bigquery.SchemaField("data", "DATE", mode="REQUIRED"),
    *[bigquery.SchemaField(c, "STRING") for c in CAMPOS],
    bigquery.SchemaField("origem", "STRING"),  # planilha | portal | importacao
    bigquery.SchemaField("criado_em", "TIMESTAMP"),
    bigquery.SchemaField("criado_por", "STRING"),
    bigquery.SchemaField("atualizado_em", "TIMESTAMP"),
    bigquery.SchemaField("atualizado_por", "STRING"),
]

# coluna da planilha antiga -> apelidos (sem acento/caixa, "contém"), na ordem de busca
_COLUNAS_PLANILHA: dict[str, list[str]] = {
    "data": ["data"],
    "campanha": ["campanha", "assunto", "titulo", "title"],
    "canal": ["canal", "channel"],
    "direcionamento": ["direcionamento", "direcion", "target", "segmento"],
    "status": ["status", "situacao"],
    "produto": ["produto", "product"],
    "observacao": ["observacao", "obs", "observation"],
    "horario": ["horario"],
    "publico": ["publico"],
    "emarsys": ["emarsys"],
}

_lock = threading.Lock()
_cache: dict[str, Any] = {"em": 0.0, "eventos": None, "tabela_ok": False}


class EventoNaoEncontrado(LookupError):
    pass


def _tabela() -> str:
    return f"{_PROJECT_ID}.{_DATASET}.{TABELA}"


def _agora() -> str:
    return datetime.now(timezone.utc).isoformat()


def _linha(dados: dict[str, Any], origem: str, usuario: str) -> dict[str, Any]:
    agora = _agora()
    return {
        "id": uuid.uuid4().hex,
        "data": dados["data"],
        **{c: str(dados.get(c) or "").strip() for c in CAMPOS},
        "origem": origem,
        "criado_em": agora,
        "criado_por": usuario,
        "atualizado_em": agora,
        "atualizado_por": usuario,
    }


def _carregar_linhas(linhas: list[dict[str, Any]], disposicao: str) -> None:
    job = _cliente().load_table_from_json(
        linhas,
        _tabela(),
        job_config=bigquery.LoadJobConfig(
            schema=_SCHEMA,
            create_disposition=bigquery.CreateDisposition.CREATE_IF_NEEDED,
            write_disposition=disposicao,
        ),
        timeout=_TIMEOUT_S,
    )
    job.result(timeout=_TIMEOUT_S)


def _linhas_da_planilha() -> list[dict[str, Any]]:
    """Campanhas da planilha antiga, no formato da tabela."""
    from backend.event_sources import SPREADSHEET_ID, load_google_sheet

    if not SPREADSHEET_ID:
        return []
    df = load_google_sheet()
    if df.empty:
        return []
    cabecalho = [str(c) for c in df.columns]
    normal = [_norm(c) for c in cabecalho]
    mapa: dict[str, str] = {}
    for campo, apelidos in _COLUNAS_PLANILHA.items():
        for apelido in apelidos:
            i = next((i for i, c in enumerate(normal) if c and apelido in c and cabecalho[i] not in mapa.values()), None)
            if i is not None:
                mapa[campo] = cabecalho[i]
                break
    if "data" not in mapa:
        raise RuntimeError("Planilha do calendário sem coluna Data; migração interrompida")

    linhas, sem_data = [], 0
    for registro in df.to_dict(orient="records"):
        bruto = str(registro.get(mapa["data"]) or "").strip()
        try:
            d = date_parser.parse(bruto, dayfirst=True).date() if bruto else None
        except (ValueError, OverflowError):
            d = None
        if d is None:
            if any(str(v).strip() for v in registro.values()):
                sem_data += 1
            continue
        dados = {"data": d.isoformat(), **{c: registro.get(col, "") for c, col in mapa.items() if c != "data"}}
        linhas.append(_linha(dados, "planilha", "migracao"))
    if sem_data:
        _log.warning("calendario: %s linha(s) da planilha sem data valida nao foram copiadas", sem_data)
    return linhas


def _garantir_tabela() -> None:
    """Cria a tabela na primeira vez, já com as campanhas da planilha."""
    if _cache["tabela_ok"]:
        return
    cliente = _cliente()
    try:
        tabela = cliente.get_table(_tabela(), timeout=_TIMEOUT_S)
        # Coluna nova numa tabela que já existia (ex.: "omni", dez/2026): acrescenta sem mexer nos dados.
        existentes = {f.name for f in tabela.schema}
        faltando = [f for f in _SCHEMA if f.name not in existentes]
        if faltando:
            tabela.schema = [*tabela.schema, *faltando]
            cliente.update_table(tabela, ["schema"], timeout=_TIMEOUT_S)
            _log.info("calendario: coluna(s) %s acrescentada(s)", ", ".join(f.name for f in faltando))
    except NotFound:
        linhas = _linhas_da_planilha()
        if linhas:
            # WRITE_EMPTY: se outra chamada já criou e preencheu, falha em vez de duplicar
            _carregar_linhas(linhas, bigquery.WriteDisposition.WRITE_EMPTY)
        else:
            cliente.create_table(bigquery.Table(_tabela(), schema=_SCHEMA), exists_ok=True, timeout=_TIMEOUT_S)
        _log.info("calendario: tabela %s criada com %s campanha(s) da planilha", _tabela(), len(linhas))
    _cache["tabela_ok"] = True


def _invalidar() -> None:
    _cache["eventos"] = None


def listar() -> list[dict[str, Any]]:
    """Todos os eventos (cache de 30 s, limpo a cada gravação)."""
    with _lock:
        if _cache["eventos"] is not None and time.monotonic() - _cache["em"] < _CACHE_TTL_S:
            return _cache["eventos"]
        _garantir_tabela()
        sql = (
            f"SELECT id, data, {', '.join(CAMPOS)} FROM `{_tabela()}` "
            "ORDER BY data, horario, canal"
        )
        eventos = []
        for r in _cliente().query(sql, timeout=_TIMEOUT_S).result(timeout=_TIMEOUT_S):
            ev = {c: r[c] or "" for c in CAMPOS}
            ev["id"] = r["id"]
            ev["data"] = r["data"].isoformat() if isinstance(r["data"], date) else str(r["data"])
            eventos.append(ev)
        _cache.update(em=time.monotonic(), eventos=eventos)
        return eventos


def incluir(eventos: list[dict[str, Any]], usuario: str, origem: str = "portal") -> list[str]:
    """Inclui eventos de uma vez (tudo ou nada). Devolve os ids."""
    if not eventos:
        return []
    with _lock:
        _garantir_tabela()
        linhas = [_linha(e, origem, usuario) for e in eventos]
        _carregar_linhas(linhas, bigquery.WriteDisposition.WRITE_APPEND)
        _invalidar()
        return [l["id"] for l in linhas]


def atualizar(evento_id: str, dados: dict[str, Any], usuario: str) -> None:
    sets = ", ".join(f"{c} = @{c}" for c in CAMPOS)
    params = [
        bigquery.ScalarQueryParameter("id", "STRING", evento_id),
        bigquery.ScalarQueryParameter("data", "DATE", dados["data"]),
        bigquery.ScalarQueryParameter("usuario", "STRING", usuario),
        *[bigquery.ScalarQueryParameter(c, "STRING", str(dados.get(c) or "").strip()) for c in CAMPOS],
    ]
    sql = (
        f"UPDATE `{_tabela()}` SET data = @data, {sets}, "
        "atualizado_em = CURRENT_TIMESTAMP(), atualizado_por = @usuario WHERE id = @id"
    )
    _dml(sql, params)


def finalizar_automatico(ids: list[str], status: str, status_abertos: list[str], usuario: str) -> None:
    """Muda o status só dos eventos que ainda estão abertos (não sobrescreve edição feita no meio tempo)."""
    params = [
        bigquery.ArrayQueryParameter("ids", "STRING", ids),
        bigquery.ArrayQueryParameter("abertos", "STRING", status_abertos),
        bigquery.ScalarQueryParameter("status", "STRING", status),
        bigquery.ScalarQueryParameter("usuario", "STRING", usuario),
    ]
    sql = (
        f"UPDATE `{_tabela()}` SET status = @status, atualizado_em = CURRENT_TIMESTAMP(), atualizado_por = @usuario "
        "WHERE id IN UNNEST(@ids) AND LOWER(TRIM(IFNULL(status, ''))) IN UNNEST(@abertos)"
    )
    with _lock:
        _garantir_tabela()
        job = _cliente().query(sql, job_config=bigquery.QueryJobConfig(query_parameters=params), timeout=_TIMEOUT_S)
        job.result(timeout=_TIMEOUT_S)
        _invalidar()


def excluir(evento_id: str) -> None:
    _dml(f"DELETE FROM `{_tabela()}` WHERE id = @id", [bigquery.ScalarQueryParameter("id", "STRING", evento_id)])


def _dml(sql: str, params: list[bigquery.ScalarQueryParameter]) -> None:
    with _lock:
        _garantir_tabela()
        job = _cliente().query(sql, job_config=bigquery.QueryJobConfig(query_parameters=params), timeout=_TIMEOUT_S)
        job.result(timeout=_TIMEOUT_S)
        _invalidar()
        if not job.num_dml_affected_rows:
            raise EventoNaoEncontrado("Campanha não encontrada (pode ter sido excluída por outra pessoa)")
