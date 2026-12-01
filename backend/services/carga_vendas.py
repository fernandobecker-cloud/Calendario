"""Carga de vendas (vendas_order.vendas_iplace) a partir do Excel/CSV do relatório de vendas.

Substitui o notebook do Colab. Diferenças de propósito:
- substitui só os DIAS presentes no arquivo (o Colab apagava o mês inteiro);
- aceita data como data do Excel ou texto dd/mm/aaaa (o Colab descartava as do Excel);
- grava com o schema atual da tabela (sem autodetect) e troca os dias numa transação
  só: ou entra tudo, ou nada muda.

Fluxo: preparar() lê o arquivo e devolve a prévia + um token; confirmar(token) grava.
"""

from __future__ import annotations

import csv
import io
import os
import re
import tempfile
import time
import unicodedata
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pandas as pd
from google.cloud import bigquery

from backend.event_sources import build_bigquery_client

PROJETO = os.getenv("BASE_VENDAS_BQ_PROJECT", "").strip()
DATASET = os.getenv("VENDAS_BQ_DATASET", "vendas_order").strip()
TABELA = os.getenv("VENDAS_BQ_TABLE", "vendas_iplace").strip()
_TIMEOUT_S = 300
_VALIDADE_S = 30 * 60
_PASTA = Path(tempfile.gettempdir()) / "carga_vendas"

OBRIGATORIAS = ("Data_Completa", "Cod_Filial", "Canal", "Status_Pedidos", "Numero_Pedido", "Vlr_Pedidos_Captados")
# Excel numérico perde zeros à esquerda; devolve no tamanho de sempre.
_ZEROS = {"Cod_Filial": 4, "Cod_Produto": 18}


class CargaInvalida(ValueError):
    pass


class CargaErroBQ(RuntimeError):
    pass


def _ref() -> str:
    return f"{PROJETO}.{DATASET}.{TABELA}"


def _cliente() -> bigquery.Client:
    if not PROJETO:
        raise CargaErroBQ("Variavel BASE_VENDAS_BQ_PROJECT nao configurada")
    try:
        return build_bigquery_client(PROJETO)
    except Exception as exc:
        raise CargaErroBQ("Falha ao autenticar no BigQuery") from exc


def normalizar_coluna(nome: Any) -> str:
    """'Cód. Produto' -> 'Cod_Produto', 'Unidade de Negócio' -> 'Unidade_de_Negocio' (igual ao Colab)."""
    s = unicodedata.normalize("NFKD", str(nome)).encode("ascii", "ignore").decode()
    s = re.sub(r"[\s/]+", "_", s.strip())
    s = re.sub(r"[^A-Za-z0-9_]", "", s)
    return re.sub(r"_+", "_", s).strip("_")


def _vazio(v: Any) -> bool:
    return v is None or (isinstance(v, float) and v != v) or (isinstance(v, str) and not v.strip()) or v is pd.NaT


def _data(v: Any) -> str | None:
    if isinstance(v, (datetime, pd.Timestamp)):
        return v.strftime("%Y-%m-%d")
    if isinstance(v, date):
        return v.isoformat()
    if not isinstance(v, str):
        return None
    t = v.strip()
    for fmt in ("%d/%m/%Y", "%Y-%m-%d", "%Y-%m-%d %H:%M:%S", "%d/%m/%Y %H:%M:%S", "%d/%m/%y"):
        try:
            return datetime.strptime(t, fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    return None


def _valor(v: Any) -> float | None:
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return None if v != v else float(v)
    t = re.sub(r"[R$\s]", "", str(v or ""))
    if not t:
        return None
    if "," in t and "." in t:  # o último separador é o decimal
        t = t.replace(".", "").replace(",", ".") if t.rfind(",") > t.rfind(".") else t.replace(",", "")
    elif "," in t:
        t = t.replace(",", ".") if re.fullmatch(r"-?\d+,\d{1,2}", t) else t.replace(",", "")
    try:
        return float(t)
    except ValueError:
        return None


def _texto(coluna: str, v: Any) -> str | None:
    if _vazio(v):
        return None
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    if isinstance(v, int) and not isinstance(v, bool):
        s = str(v)
        return s.zfill(_ZEROS[coluna]) if coluna in _ZEROS else s
    if isinstance(v, (datetime, pd.Timestamp)):
        return v.strftime("%Y-%m-%d")
    return str(v).strip()


def _ler(caminho: str, nome: str) -> pd.DataFrame:
    ext = Path(nome).suffix.lower()
    if ext in (".xlsx", ".xls", ".xlsm"):
        try:
            return pd.read_excel(caminho, dtype=object)
        except Exception as exc:
            raise CargaInvalida(f"Não consegui abrir o Excel: {exc}") from exc
    if ext in (".csv", ".txt"):
        bruto = Path(caminho).read_bytes()
        for enc in ("utf-8-sig", "latin1"):
            try:
                texto = bruto.decode(enc)
                break
            except UnicodeDecodeError:
                continue
        primeira = texto.splitlines()[0] if texto else ""
        sep = max((";", ",", "\t"), key=primeira.count)
        return pd.read_csv(io.StringIO(texto), sep=sep, dtype=str, keep_default_na=False)
    raise CargaInvalida(f"Formato não suportado ({ext or 'sem extensão'}). Use .xlsx, .xls ou .csv.")


def _schema() -> list[bigquery.SchemaField]:
    try:
        return list(_cliente().get_table(_ref()).schema)
    except CargaErroBQ:
        raise
    except Exception as exc:
        raise CargaErroBQ(f"Não consegui ler a tabela {_ref()}: {exc}") from exc


def _converter(campo: bigquery.SchemaField, v: Any) -> Any:
    tipo = campo.field_type.upper()
    if campo.name == "Data_Completa":
        return _data(v)
    if tipo in ("FLOAT", "FLOAT64", "NUMERIC", "BIGNUMERIC"):
        return None if _vazio(v) else _valor(v)
    if tipo in ("INTEGER", "INT64"):
        x = None if _vazio(v) else _valor(v)
        return None if x is None else int(round(x))
    if tipo == "DATE":
        return None if _vazio(v) else _data(v)
    if campo.name == "Vlr_Pedidos_Captados":  # STRING: grava sempre o número limpo
        x = None if _vazio(v) else _valor(v)
        return None if x is None else f"{x:.2f}"
    return _texto(campo.name, v)


def _limpar_antigos() -> None:
    _PASTA.mkdir(parents=True, exist_ok=True)
    limite = time.time() - _VALIDADE_S
    for p in _PASTA.glob("*.csv"):
        if p.stat().st_mtime < limite:
            p.unlink(missing_ok=True)


def preparar(caminho: str, nome: str) -> dict[str, Any]:
    """Lê o arquivo, valida e devolve a prévia. Nada é gravado no BigQuery aqui."""
    df = _ler(caminho, nome)
    df.columns = [normalizar_coluna(c) for c in df.columns]
    schema = _schema()
    nomes_tabela = [f.name for f in schema]

    faltam = [c for c in OBRIGATORIAS if c not in df.columns]
    if faltam:
        raise CargaInvalida(
            f"Faltam colunas obrigatórias: {', '.join(faltam)}. Colunas do arquivo: {', '.join(df.columns)}"
        )
    ignoradas = [c for c in df.columns if c not in nomes_tabela]
    vazias = [c for c in nomes_tabela if c not in df.columns]

    linhas: list[list[Any]] = []
    dias: dict[str, dict[str, float]] = {}
    rodape, sem_data, sem_pedido, sem_valor = 0, 0, 0, 0
    exemplos_sem_data: list[str] = []
    registros = df.to_dict("records")
    for r in registros:
        # "Total", "Filtros aplicados" e linhas em branco: sem filial, canal, status nem pedido
        outras = [r.get(c) for c in OBRIGATORIAS if c not in ("Data_Completa", "Vlr_Pedidos_Captados")]
        if all(_vazio(v) for v in outras):
            rodape += 1
            continue
        dia = _data(r.get("Data_Completa"))
        if not dia:
            sem_data += 1
            if len(exemplos_sem_data) < 3:
                exemplos_sem_data.append(str(r.get("Data_Completa"))[:40])
            continue
        if _vazio(r.get("Numero_Pedido")):
            sem_pedido += 1
        valor = _valor(r.get("Vlr_Pedidos_Captados"))
        if valor is None:
            sem_valor += 1
        d = dias.setdefault(dia, {"linhas": 0, "valor": 0.0})
        d["linhas"] += 1
        d["valor"] += valor or 0.0
        linhas.append([_converter(f, r.get(f.name)) for f in schema])

    if not linhas:
        raise CargaInvalida("Nenhuma linha com data válida no arquivo." + (
            f" Exemplos de data recebida: {', '.join(exemplos_sem_data)}" if exemplos_sem_data else ""))

    _limpar_antigos()
    token = uuid.uuid4().hex
    with open(_PASTA / f"{token}.csv", "w", newline="", encoding="utf-8") as fh:
        escritor = csv.writer(fh)
        for linha in linhas:
            escritor.writerow(["" if v is None else v for v in linha])
    (_PASTA / f"{token}.meta").write_text(",".join(sorted(dias)), encoding="utf-8")

    atuais = _contagem_por_dia(sorted(dias))
    return {
        "token": token,
        "arquivo": nome,
        "linhas": len(linhas),
        "valor": round(sum(d["valor"] for d in dias.values()), 2),
        "dias": [
            {"dia": k, "linhas": v["linhas"], "valor": round(v["valor"], 2),
             "linhas_hoje": atuais.get(k, {}).get("linhas", 0), "valor_hoje": atuais.get(k, {}).get("valor", 0.0)}
            for k, v in sorted(dias.items())
        ],
        "descartadas": {"rodape_ou_vazias": rodape, "data_invalida": sem_data},
        "exemplos_data_invalida": exemplos_sem_data,
        "avisos": {"sem_numero_pedido": sem_pedido, "sem_valor": sem_valor},
        "colunas_ignoradas": ignoradas,
        "colunas_vazias": vazias,
        "tabela": _ref(),
    }


def _contagem_por_dia(dias: list[str]) -> dict[str, dict[str, float]]:
    sql = f"""
        SELECT CAST(Data_Completa AS STRING) AS dia, COUNT(*) AS linhas,
               ROUND(SUM(COALESCE(SAFE_CAST(REGEXP_REPLACE(COALESCE(TRIM(CAST(Vlr_Pedidos_Captados AS STRING)), ''),
                     r'[^0-9.]', '') AS FLOAT64), 0)), 2) AS valor
        FROM `{_ref()}`
        WHERE CAST(Data_Completa AS STRING) IN UNNEST(@dias)
        GROUP BY dia
    """
    cfg = bigquery.QueryJobConfig(query_parameters=[bigquery.ArrayQueryParameter("dias", "STRING", dias)])
    try:
        rows = _cliente().query(sql, job_config=cfg).result(timeout=_TIMEOUT_S)
    except Exception as exc:
        raise CargaErroBQ(f"Falha ao consultar a tabela atual: {exc}") from exc
    return {r["dia"]: {"linhas": r["linhas"], "valor": float(r["valor"] or 0)} for r in rows}


def confirmar(token: str, usuario: str) -> dict[str, Any]:
    """Troca os dias do arquivo na tabela, numa transação só."""
    if not re.fullmatch(r"[0-9a-f]{32}", token or ""):
        raise CargaInvalida("Prévia inválida.")
    arquivo, meta = _PASTA / f"{token}.csv", _PASTA / f"{token}.meta"
    if not arquivo.exists() or not meta.exists():
        raise CargaInvalida("A prévia expirou (30 min) ou o portal reiniciou. Envie o arquivo de novo.")
    dias = [d for d in meta.read_text(encoding="utf-8").split(",") if d]

    cliente = _cliente()
    schema = _schema()
    staging = f"{PROJETO}.{DATASET}._carga_vendas_{token[:12]}"
    try:
        tabela_tmp = bigquery.Table(staging, schema=schema)
        tabela_tmp.expires = datetime.now(timezone.utc) + timedelta(hours=6)
        cliente.create_table(tabela_tmp, exists_ok=True)
        job_cfg = bigquery.LoadJobConfig(schema=schema, source_format=bigquery.SourceFormat.CSV,
                                         write_disposition=bigquery.WriteDisposition.WRITE_TRUNCATE)
        with open(arquivo, "rb") as fh:
            cliente.load_table_from_file(fh, staging, job_config=job_cfg).result(timeout=_TIMEOUT_S)

        colunas = ", ".join(f"`{f.name}`" for f in schema)
        script = f"""
            BEGIN TRANSACTION;
            DELETE FROM `{_ref()}` WHERE CAST(Data_Completa AS STRING) IN UNNEST(@dias);
            INSERT INTO `{_ref()}` ({colunas}) SELECT {colunas} FROM `{staging}`;
            COMMIT TRANSACTION;
        """
        cfg = bigquery.QueryJobConfig(query_parameters=[bigquery.ArrayQueryParameter("dias", "STRING", dias)])
        cliente.query(script, job_config=cfg).result(timeout=_TIMEOUT_S)
    except Exception as exc:
        raise CargaErroBQ(f"A carga falhou e a tabela ficou como estava: {exc}") from exc
    finally:
        try:
            cliente.delete_table(staging, not_found_ok=True)
        except Exception:
            pass

    arquivo.unlink(missing_ok=True)
    meta.unlink(missing_ok=True)
    depois = _contagem_por_dia(dias)
    return {
        "dias": [{"dia": d, **depois.get(d, {"linhas": 0, "valor": 0.0})} for d in dias],
        "linhas": sum(v["linhas"] for v in depois.values()),
        "por_mes": distribuicao_por_mes(),
        "usuario": usuario,
    }


def distribuicao_por_mes(meses: int = 6) -> list[dict[str, Any]]:
    sql = f"""
        SELECT SUBSTR(CAST(Data_Completa AS STRING), 1, 7) AS mes, COUNT(*) AS linhas,
               COUNT(DISTINCT CAST(Data_Completa AS STRING)) AS dias,
               MAX(CAST(Data_Completa AS STRING)) AS ultimo_dia
        FROM `{_ref()}`
        WHERE REGEXP_CONTAINS(CAST(Data_Completa AS STRING), r'^\\d{{4}}-\\d{{2}}-\\d{{2}}$')
        GROUP BY mes ORDER BY mes DESC LIMIT {int(meses)}
    """
    try:
        rows = _cliente().query(sql).result(timeout=_TIMEOUT_S)
    except Exception as exc:
        raise CargaErroBQ(f"Falha ao consultar a tabela: {exc}") from exc
    return [dict(r.items()) for r in rows]
