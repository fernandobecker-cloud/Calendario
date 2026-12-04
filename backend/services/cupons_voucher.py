"""Cupons do Gerenciamento de voucher omnicanal da Emarsys, copiados para o BigQuery.

Desde nov/2026 o cupom de primeira compra deixou de ser gravado num campo do
contato (17804) e passou a ser atribuído pelos conjuntos ("pools") de voucher
omnicanal. A API de vouchers (`/api/coupon/v2`) não tem consulta por contato:
só exporta o conjunto inteiro, de forma assíncrona (inicia -> acompanha ->
baixa), com o filtro `assignedSince`. Então o portal sincroniza os conjuntos
para a tabela `cupons_voucher` e o SAC consulta a tabela pelo contact_id.

- Primeira sincronização de cada conjunto: completa. Depois, incremental, a
  partir do início da última sincronização boa menos 1 dia de margem (as
  linhas repetidas são resolvidas no MERGE por pool + código).
- Do arquivo exportado só ficam pool, código, contact_id e data de atribuição;
  nome e e-mail são descartados (a Emarsys já tem).
- Permissões necessárias na credencial OAuth do portal: coupon.pools.list,
  coupon.pools.get, coupon.pools.exports.create, coupon.pools.exports.get,
  coupon.pools.exports.download.
- Agendador interno (thread) a cada CUPONS_VOUCHER_SYNC_MINUTOS (padrão 30;
  0 desliga). O portal roda com 1 worker, então não há duas threads.
"""

from __future__ import annotations

import csv
import gzip
import io
import logging
import os
import threading
import time
import zipfile
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urljoin
from zoneinfo import ZoneInfo

import requests
from dateutil import parser as date_parser
from google.cloud import bigquery

from backend.services.agente_planilha import _DATASET, _PROJECT_ID, _cliente
from backend.services.emarsys_client import EMARSYS_BASE_URL, EmarsysClient

_log = logging.getLogger(__name__)

TABELA = "cupons_voucher"
TABELA_STAGE = "cupons_voucher_stage"
TABELA_SYNC = "cupons_voucher_sync"

_HOST = EMARSYS_BASE_URL.split("/api/")[0] if "/api/" in EMARSYS_BASE_URL else "https://api.emarsys.net"
COUPON_BASE_URL = os.getenv("EMARSYS_COUPON_BASE_URL", f"{_HOST}/api/coupon/v2").strip().rstrip("/")

INTERVALO_MIN = int(os.getenv("CUPONS_VOUCHER_SYNC_MINUTOS", "30") or 0)
_MARGEM = timedelta(days=1)
_FUSO_BR = ZoneInfo("America/Sao_Paulo")
_ESPERA_EXPORT_S = 15 * 60
_TIMEOUT_BQ_S = 120

_SCHEMA = [
    bigquery.SchemaField("pool_id", "INT64", mode="REQUIRED"),
    bigquery.SchemaField("pool_nome", "STRING"),
    bigquery.SchemaField("codigo", "STRING", mode="REQUIRED"),
    bigquery.SchemaField("contact_id", "STRING", mode="REQUIRED"),
    bigquery.SchemaField("atribuido_em", "DATETIME"),  # como vem no arquivo (horário da Emarsys)
    bigquery.SchemaField("sincronizado_em", "TIMESTAMP"),
]

_SCHEMA_SYNC = [
    bigquery.SchemaField("executado_em", "TIMESTAMP", mode="REQUIRED"),
    bigquery.SchemaField("iniciado_em", "TIMESTAMP", mode="REQUIRED"),
    bigquery.SchemaField("pool_id", "INT64", mode="REQUIRED"),
    bigquery.SchemaField("pool_nome", "STRING"),
    bigquery.SchemaField("modo", "STRING"),  # completo | incremental
    bigquery.SchemaField("linhas", "INT64"),
    bigquery.SchemaField("erro", "STRING"),
    bigquery.SchemaField("executado_por", "STRING"),
]

_lock = threading.Lock()
_estado: dict[str, Any] = {"iniciado": False, "rodando": False, "inicio": None, "fim": None,
                           "resultado": None, "erro": None}


class CuponsErro(RuntimeError):
    pass


def _tab(nome: str) -> str:
    return f"{_PROJECT_ID}.{_DATASET}.{nome}"


def _agora() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


# ---------------------------------------------------------------------------
# API de vouchers
# ---------------------------------------------------------------------------

def _url(caminho_ou_url: str) -> str:
    if caminho_ou_url.startswith("http"):
        return caminho_ou_url
    if caminho_ou_url.startswith("/api/"):
        return urljoin(_HOST + "/", caminho_ou_url.lstrip("/"))
    return f"{COUPON_BASE_URL}/{caminho_ou_url.lstrip('/')}"


def _permissao(metodo: str, url: str) -> str:
    if "/exports" in url:
        if metodo == "POST":
            return "coupon.pools.exports.create"
        return "coupon.pools.exports.download" if "download" in url else "coupon.pools.exports.get"
    return "coupon.pools.list" if url.rstrip("/").endswith("couponPools") else "coupon.pools.get"


def _acao(metodo: str, url: str) -> str:
    return {
        "coupon.pools.exports.create": "iniciar o export",
        "coupon.pools.exports.get": "acompanhar o export",
        "coupon.pools.exports.download": "baixar o export",
        "coupon.pools.list": "listar os conjuntos",
        "coupon.pools.get": "ler o conjunto",
    }[_permissao(metodo, url)]


def _chamar(cliente: EmarsysClient, metodo: str, caminho: str, **kwargs) -> requests.Response:
    url = _url(caminho)
    resp = requests.request(metodo, url, headers=cliente.headers(), timeout=60, **kwargs)
    if resp.status_code in (401, 403):
        raise CuponsErro(
            f"Sem permissão na API de vouchers (HTTP {resp.status_code}) ao {_acao(metodo, url)}: ative "
            f"{_permissao(metodo, url)} na credencial OAuth do portal."
        )
    if resp.status_code >= 400:
        raise CuponsErro(f"API de vouchers devolveu HTTP {resp.status_code} em {metodo} {url}: {resp.text[:300]}")
    return resp


def _lista(data: Any) -> list[dict[str, Any]]:
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        for chave in ("data", "items", "value"):
            if isinstance(data.get(chave), list):
                return data[chave]
    return []


def listar_pools(cliente: EmarsysClient | None = None) -> list[dict[str, Any]]:
    cliente = cliente or EmarsysClient()
    pools: list[dict[str, Any]] = []
    pular = 0
    while True:
        pagina = _lista(_chamar(cliente, "GET", "couponPools", params={"$skip": pular, "$top": 1000}).json())
        pools.extend(pagina)
        if len(pagina) < 1000:
            break
        pular += 1000
    return [
        {
            "id": int(p["id"]),
            "nome": p.get("name"),
            "atribuidos": p.get("numberOfAssignedCodes"),
            "disponiveis": p.get("numberOfAvailableCodes"),
            "atualizado_em": p.get("updatedAt"),
        }
        for p in pools
        if p.get("id") is not None
    ]


def _iniciar_export(cliente: EmarsysClient, pool_id: int, desde: datetime | None) -> dict[str, Any]:
    corpo: dict[str, Any] = {}
    if desde:
        corpo["filters"] = {"assignedSince": desde.strftime("%Y-%m-%dT%H:%M:%SZ")}
    resp = _chamar(cliente, "POST", f"couponPools/{pool_id}/exports", json=corpo)
    dados = resp.json() if resp.content else {}
    if resp.status_code == 208 and (dados.get("filters") or {}) != corpo.get("filters", {}):
        # Já havia um export (de outra pessoa ou da tela) rodando nesse conjunto,
        # com outros filtros: espera esse terminar na próxima rodada.
        raise CuponsErro("Já existe um export em andamento neste conjunto; tenta de novo na próxima sincronização.")
    local = resp.headers.get("Location") or f"couponPools/{pool_id}/exports/{dados.get('id')}"
    return {"local": local, "dados": dados, "espera": _retry_after(resp)}


def _retry_after(resp: requests.Response) -> int:
    try:
        valor = int(resp.headers.get("Retry-After") or resp.headers.get("RetryAfter") or 10)
    except ValueError:
        valor = 10
    return max(5, min(valor, 30))


def _acompanhar(cliente: EmarsysClient, local: str) -> tuple[dict[str, Any], int]:
    resp = _chamar(cliente, "GET", local)
    return (resp.json() if resp.content else {}), _retry_after(resp)


_CAMPOS_LINK = ("downloadUri", "downloadUrl", "downloadURL", "download_uri", "download_url", "url", "uri", "link")


def _link(dados: Any) -> str | None:
    if isinstance(dados, dict):
        for campo in _CAMPOS_LINK:
            if isinstance(dados.get(campo), str) and dados[campo]:
                return dados[campo]
        for chave in ("data", "export"):
            if isinstance(dados.get(chave), dict):
                achado = _link(dados[chave])
                if achado:
                    return achado
    return None


def _get(cliente: EmarsysClient, url: str) -> requests.Response:
    url = _url(url)
    # Link pré-assinado de storage não aceita o Bearer; a API sim.
    headers = {**cliente.headers(), "Accept": "text/csv, application/json"} if url.startswith(_HOST) else {}
    resp = requests.get(url, headers=headers, timeout=300)
    if resp.status_code in (401, 403) and url.startswith(_HOST):
        raise CuponsErro(f"Sem permissão na API de vouchers (HTTP {resp.status_code}) ao baixar o export: "
                         "ative coupon.pools.exports.download na credencial OAuth do portal.")
    if resp.status_code >= 400:
        raise CuponsErro(f"Falha ao baixar o export (HTTP {resp.status_code} em {url}): {resp.text[:300]}")
    return resp


def _baixar(cliente: EmarsysClient, pool_id: int, local: str, dados: dict[str, Any]) -> bytes:
    """Baixa o arquivo do export terminado: pelo link da resposta, se houver; senão pelo
    endpoint "Download export" (.../exports/{id}/download), que pode devolver o arquivo
    ou um JSON com o link."""
    link = _link(dados)
    if not link:
        export_id = dados.get("id")
        base = local.rstrip("/")
        if export_id is not None and not base.endswith(f"/{export_id}"):
            base = f"couponPools/{pool_id}/exports/{export_id}"
        link = f"{base}/download"
    resp = _get(cliente, link)
    if "json" in (resp.headers.get("Content-Type") or "").lower():
        try:
            corpo = resp.json()
        except ValueError:
            corpo = None
        interno = _link(corpo)
        if not interno:
            raise CuponsErro(f"Download do export devolveu JSON sem link do arquivo: {resp.text[:300]}")
        resp = _get(cliente, interno)
    return resp.content


# ---------------------------------------------------------------------------
# Leitura do arquivo exportado
# ---------------------------------------------------------------------------

_COLS_CONTATO = {"user_id", "userid", "contact_id", "contactid", "contact id", "user id"}
_COLS_CODIGO = {"code", "coupon", "coupon_code", "voucher", "voucher_code", "codigo", "código"}


def _texto(conteudo: bytes) -> str:
    if conteudo[:2] == b"\x1f\x8b":
        conteudo = gzip.decompress(conteudo)
    elif conteudo[:2] == b"PK":
        with zipfile.ZipFile(io.BytesIO(conteudo)) as z:
            nomes = [n for n in z.namelist() if not n.endswith("/")]
            if not nomes:
                raise CuponsErro("Export veio como .zip vazio.")
            conteudo = z.read(nomes[0])
    for cod in ("utf-8-sig", "latin-1"):
        try:
            return conteudo.decode(cod)
        except UnicodeDecodeError:
            continue
    raise CuponsErro("Não foi possível ler o texto do export.")


def _data(valor: str) -> str | None:
    valor = (valor or "").strip()
    if not valor:
        return None
    try:
        dt = date_parser.parse(valor)
        if dt.tzinfo:  # a API manda em UTC (...Z); grava no horário de Brasília
            dt = dt.astimezone(_FUSO_BR)
        return dt.replace(tzinfo=None, microsecond=0).isoformat()
    except (ValueError, OverflowError):
        return None


def ler_export(conteudo: bytes, pool_id: int, pool_nome: str | None) -> list[dict[str, Any]]:
    """Linhas do export -> registros da tabela. Ignora códigos sem contato (não atribuídos) e o -1."""
    texto = _texto(conteudo)
    if not texto.strip():
        return []
    try:
        dialeto = csv.Sniffer().sniff(texto[:4096], delimiters=",;\t")
    except csv.Error:
        dialeto = csv.excel
    leitor = csv.reader(io.StringIO(texto), dialeto)
    cabecalho = [c.strip() for c in next(leitor, [])]
    norm = [c.lower() for c in cabecalho]

    i_contato = next((i for i, c in enumerate(norm) if c in _COLS_CONTATO), None)
    if i_contato is None:
        raise CuponsErro(f"Export sem coluna de contato (user_id). Cabeçalho recebido: {cabecalho[:8]}")
    i_codigo = next((i for i, c in enumerate(norm) if c in _COLS_CODIGO), 0)  # na tela, a 1ª coluna é o código
    i_data = next((i for i, c in enumerate(norm) if "date" in c or "assign" in c or "atribu" in c), None)

    agora = _agora().isoformat()
    registros: dict[str, dict[str, Any]] = {}
    for linha in leitor:
        if len(linha) <= max(i_contato, i_codigo):
            continue
        codigo = linha[i_codigo].strip()
        contato = linha[i_contato].strip()
        if not codigo or not contato.isdigit():  # vazio = não atribuído; "-1" não é contato
            continue
        registros[codigo] = {
            "pool_id": pool_id,
            "pool_nome": pool_nome,
            "codigo": codigo,
            "contact_id": contato,
            "atribuido_em": _data(linha[i_data]) if i_data is not None and i_data < len(linha) else None,
            "sincronizado_em": agora,
        }
    return list(registros.values())


# ---------------------------------------------------------------------------
# BigQuery
# ---------------------------------------------------------------------------

def _garantir_tabelas(bq: bigquery.Client) -> None:
    for nome, schema in ((TABELA, _SCHEMA), (TABELA_SYNC, _SCHEMA_SYNC)):
        tabela = bigquery.Table(_tab(nome), schema=schema)
        bq.create_table(tabela, exists_ok=True, timeout=_TIMEOUT_BQ_S)


def _ultimas_sincronizacoes(bq: bigquery.Client) -> dict[int, datetime]:
    sql = f"""
SELECT pool_id, MAX(iniciado_em) AS iniciado_em
FROM `{_tab(TABELA_SYNC)}`
WHERE erro IS NULL
GROUP BY pool_id
"""
    return {int(r["pool_id"]): r["iniciado_em"] for r in bq.query(sql).result(timeout=_TIMEOUT_BQ_S)}


def _gravar(bq: bigquery.Client, registros: list[dict[str, Any]]) -> None:
    if not registros:
        return
    bq.load_table_from_json(
        registros,
        _tab(TABELA_STAGE),
        job_config=bigquery.LoadJobConfig(
            schema=_SCHEMA,
            create_disposition=bigquery.CreateDisposition.CREATE_IF_NEEDED,
            write_disposition=bigquery.WriteDisposition.WRITE_TRUNCATE,
        ),
    ).result(timeout=_TIMEOUT_BQ_S)
    bq.query(f"""
MERGE `{_tab(TABELA)}` t
USING `{_tab(TABELA_STAGE)}` s
ON t.pool_id = s.pool_id AND t.codigo = s.codigo
WHEN MATCHED THEN UPDATE SET
  pool_nome = s.pool_nome, contact_id = s.contact_id,
  atribuido_em = COALESCE(s.atribuido_em, t.atribuido_em), sincronizado_em = s.sincronizado_em
WHEN NOT MATCHED THEN INSERT ROW
""").result(timeout=_TIMEOUT_BQ_S)


def _registrar(bq: bigquery.Client, execucoes: list[dict[str, Any]]) -> None:
    if not execucoes:
        return
    bq.load_table_from_json(
        execucoes,
        _tab(TABELA_SYNC),
        job_config=bigquery.LoadJobConfig(schema=_SCHEMA_SYNC,
                                          write_disposition=bigquery.WriteDisposition.WRITE_APPEND),
    ).result(timeout=_TIMEOUT_BQ_S)


# ---------------------------------------------------------------------------
# Sincronização
# ---------------------------------------------------------------------------

def sincronizar(usuario: str = "agendador", completa: bool = False) -> dict[str, Any]:
    """Exporta todos os conjuntos e grava no BigQuery. Bloqueia até terminar (até ~15 min)."""
    if not _lock.acquire(blocking=False):
        raise CuponsErro("Já existe uma sincronização de cupons em andamento.")
    _estado.update(rodando=True, inicio=_agora().isoformat(), erro=None)
    try:
        resultado = _sincronizar(usuario, completa)
        _estado.update(resultado=resultado, erro=None)
        return resultado
    except Exception as exc:
        _estado.update(erro=str(exc))
        raise
    finally:
        _estado.update(rodando=False, fim=_agora().isoformat())
        _lock.release()


def _sincronizar(usuario: str, completa: bool) -> dict[str, Any]:
    cliente = EmarsysClient()
    bq = _cliente()
    _garantir_tabelas(bq)
    ultimas = {} if completa else _ultimas_sincronizacoes(bq)
    iniciado = _agora()

    pendentes: dict[int, dict[str, Any]] = {}
    execucoes: list[dict[str, Any]] = []

    def registrar(pool: dict[str, Any], modo: str, linhas: int, erro: str | None) -> None:
        execucoes.append({
            "executado_em": _agora().isoformat(), "iniciado_em": iniciado.isoformat(),
            "pool_id": pool["id"], "pool_nome": pool["nome"], "modo": modo,
            "linhas": linhas, "erro": erro, "executado_por": usuario,
        })

    pools = listar_pools(cliente)
    for pool in pools:
        anterior = ultimas.get(pool["id"])
        desde = anterior - _MARGEM if anterior else None
        modo = "incremental" if desde else "completo"
        try:
            pendentes[pool["id"]] = {"pool": pool, "modo": modo, **_iniciar_export(cliente, pool["id"], desde)}
        except Exception as exc:
            registrar(pool, modo, 0, str(exc)[:500])

    registros: list[dict[str, Any]] = []
    prazo = time.monotonic() + _ESPERA_EXPORT_S
    while pendentes:
        espera = 5
        for pool_id in list(pendentes):
            item = pendentes[pool_id]
            try:
                dados = item["dados"]
                if dados.get("status") != "finished":
                    dados, item["espera"] = _acompanhar(cliente, item["local"])
                    item["dados"] = dados
                status = dados.get("status")
                if status == "finished":
                    try:
                        conteudo = _baixar(cliente, pool_id, item["local"], dados)
                    except CuponsErro as exc:
                        raise CuponsErro(f"{exc} | resposta do export: {str(dados)[:300]}") from exc
                    linhas = ler_export(conteudo, pool_id, item["pool"]["nome"])
                    registros.extend(linhas)
                    registrar(item["pool"], item["modo"], len(linhas), None)
                    del pendentes[pool_id]
                elif status == "failed":
                    raise CuponsErro("A Emarsys marcou o export como failed.")
                else:
                    espera = max(espera, item["espera"])
            except Exception as exc:
                registrar(item["pool"], item["modo"], 0, str(exc)[:500])
                del pendentes[pool_id]
        if pendentes:
            if time.monotonic() > prazo:
                for item in pendentes.values():
                    registrar(item["pool"], item["modo"], 0, "Export não terminou em 15 minutos.")
                break
            time.sleep(espera)

    # Grava primeiro os cupons e só depois o registro da execução: se o MERGE
    # falhar, a próxima rodada repete o mesmo período.
    try:
        _gravar(bq, registros)
    except Exception as exc:
        for e in execucoes:
            if e["erro"] is None:
                e["erro"] = f"Falha ao gravar no BigQuery: {exc}"[:500]
    _registrar(bq, execucoes)

    return {
        "iniciado_em": iniciado.isoformat(),
        "conjuntos": [
            {"pool_id": e["pool_id"], "nome": e["pool_nome"], "modo": e["modo"], "linhas": e["linhas"], "erro": e["erro"]}
            for e in execucoes
        ],
        "linhas": sum(e["linhas"] for e in execucoes if e["erro"] is None),
    }


def sincronizar_em_segundo_plano(usuario: str, completa: bool = False) -> bool:
    """Dispara a sincronização numa thread. False se já havia uma rodando."""
    if _estado["rodando"]:
        return False

    def rodar() -> None:
        try:
            sincronizar(usuario, completa)
        except Exception:
            _log.exception("Falha na sincronização de cupons")

    threading.Thread(target=rodar, name="cupons-voucher-manual", daemon=True).start()
    return True


def _loop() -> None:
    time.sleep(60)  # deixa o servidor subir antes da primeira rodada
    while True:
        try:
            sincronizar("agendador")
        except Exception:
            _log.exception("Falha na sincronização agendada de cupons")
        time.sleep(INTERVALO_MIN * 60)


def iniciar() -> None:
    if _estado["iniciado"] or INTERVALO_MIN <= 0:
        return
    _estado["iniciado"] = True
    threading.Thread(target=_loop, name="cupons-voucher", daemon=True).start()


# ---------------------------------------------------------------------------
# Consulta (SAC) e situação (Adm)
# ---------------------------------------------------------------------------

def cupons_dos_contatos(contact_ids: list[str]) -> dict[str, Any]:
    """Cupons atribuídos aos contatos (todos os contact_ids do CPF) + quando foi a última sincronização boa."""
    bq = _cliente()
    params = [bigquery.ArrayQueryParameter("ids", "STRING", [str(c) for c in contact_ids])]
    sql = f"""
SELECT pool_nome, codigo, contact_id, atribuido_em
FROM `{_tab(TABELA)}`
WHERE contact_id IN UNNEST(@ids)
ORDER BY atribuido_em DESC
"""
    try:
        linhas = list(bq.query(sql, job_config=bigquery.QueryJobConfig(query_parameters=params))
                      .result(timeout=_TIMEOUT_BQ_S))
        atualizado = list(bq.query(f"SELECT MAX(iniciado_em) AS em FROM `{_tab(TABELA_SYNC)}` WHERE erro IS NULL")
                          .result(timeout=_TIMEOUT_BQ_S))
    except Exception as exc:
        if "Not found" in str(exc):
            return {"itens": [], "atualizado_em": None, "sincronizado": False}
        raise
    em = atualizado[0]["em"] if atualizado else None
    return {
        "itens": [
            {"conjunto": r["pool_nome"], "codigo": r["codigo"], "contact_id": r["contact_id"],
             "atribuido_em": r["atribuido_em"].isoformat() if r["atribuido_em"] else None}
            for r in linhas
        ],
        "atualizado_em": em.isoformat() if em else None,
        "sincronizado": em is not None,
    }


def situacao() -> dict[str, Any]:
    info: dict[str, Any] = {
        "agendador_minutos": INTERVALO_MIN,
        "rodando": _estado["rodando"],
        "ultima_execucao": {"inicio": _estado["inicio"], "fim": _estado["fim"],
                            "resultado": _estado["resultado"], "erro": _estado["erro"]},
        "conjuntos": [],
        "total_cupons": None,
    }
    try:
        bq = _cliente()
        sql = f"""
SELECT pool_id, ARRAY_AGG(STRUCT(pool_nome, executado_em, modo, linhas, erro) ORDER BY executado_em DESC LIMIT 1)[OFFSET(0)] AS u,
  MAX(IF(erro IS NULL, iniciado_em, NULL)) AS ultimo_ok
FROM `{_tab(TABELA_SYNC)}`
GROUP BY pool_id
ORDER BY pool_id
"""
        contagem = {int(r["pool_id"]): r["n"] for r in bq.query(
            f"SELECT pool_id, COUNT(*) AS n FROM `{_tab(TABELA)}` GROUP BY pool_id").result(timeout=_TIMEOUT_BQ_S)}
        for r in bq.query(sql).result(timeout=_TIMEOUT_BQ_S):
            u = r["u"]
            info["conjuntos"].append({
                "pool_id": r["pool_id"], "nome": u["pool_nome"],
                "ultima_execucao": u["executado_em"].isoformat() if u["executado_em"] else None,
                "modo": u["modo"], "linhas": u["linhas"], "erro": u["erro"],
                "ultimo_ok": r["ultimo_ok"].isoformat() if r["ultimo_ok"] else None,
                "cupons_na_tabela": contagem.get(int(r["pool_id"]), 0),
            })
        info["total_cupons"] = sum(contagem.values())
    except Exception as exc:
        if "Not found" not in str(exc):
            info["erro_bq"] = str(exc)
    return info
