"""Importa uma planilha de planejamento (.csv ou .xlsx) para o calendário de campanhas.

Aceita o formato do planejamento do time (ex.: Natal 2026): linhas de título antes do
cabeçalho, data sem ano (08/12), canal "E-mail", "Destino" no lugar de direcionamento.
Só lê e converte - quem grava é o endpoint de confirmação, depois da prévia.
"""

from __future__ import annotations

import csv
import io
import re
import unicodedata
from datetime import date, datetime
from typing import Any

import pandas as pd


class PlanilhaInvalida(ValueError):
    pass


def _norm(texto: Any) -> str:
    s = unicodedata.normalize("NFKD", str(texto or "")).encode("ascii", "ignore").decode("ascii")
    return re.sub(r"\s+", " ", s).strip().lower()


# campo do calendário -> nomes aceitos no cabeçalho (comparação sem acento/caixa, "contém")
CAMPOS: dict[str, list[str]] = {
    "data": ["data"],
    "horario": ["horario", "hora"],
    "canal": ["canal"],
    "campanha": ["acao / tema", "acao", "tema", "campanha"],
    "publico": ["publico", "segmento"],
    "direcionamento": ["direcionamento", "destino"],
    "produto": ["produto", "peca", "conteudo"],
    "observacao": ["observacao", "obs"],
    "status": ["status"],
    "emarsys": ["emarsys"],
}


def _ler_linhas(conteudo: bytes, nome: str) -> list[list[str]]:
    if nome.lower().endswith((".xlsx", ".xls")):
        try:
            df = pd.read_excel(io.BytesIO(conteudo), header=None, dtype=object)
        except Exception as exc:
            raise PlanilhaInvalida(f"Não consegui ler o Excel: {exc}") from exc
        linhas = []
        for linha in df.itertuples(index=False):
            celulas = []
            for v in linha:
                if v is None or (isinstance(v, float) and pd.isna(v)):
                    celulas.append("")
                elif isinstance(v, (datetime, date)):
                    celulas.append(v.strftime("%d/%m/%Y"))
                else:
                    celulas.append(str(v).strip())
            linhas.append(celulas)
        return linhas
    for enc in ("utf-8-sig", "latin-1"):
        try:
            texto = conteudo.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    amostra = texto[:5000]
    sep = ";" if amostra.count(";") >= amostra.count(",") else ","
    return [[c.strip() for c in linha] for linha in csv.reader(io.StringIO(texto), delimiter=sep)]


def _achar_cabecalho(linhas: list[list[str]]) -> int:
    for i, linha in enumerate(linhas[:30]):
        normal = [_norm(c) for c in linha]
        if any(c == "data" or c.startswith("data ") for c in normal) and any("canal" in c for c in normal):
            return i
    raise PlanilhaInvalida("Não achei a linha de cabeçalho com as colunas Data e Canal")


def _mapear(cabecalho: list[str]) -> dict[str, int]:
    normal = [_norm(c) for c in cabecalho]
    mapa: dict[str, int] = {}
    usados: set[int] = set()
    for campo, apelidos in CAMPOS.items():
        for apelido in apelidos:
            idx = next((i for i, c in enumerate(normal) if i not in usados and c and apelido in c), None)
            if idx is not None:
                mapa[campo] = idx
                usados.add(idx)
                break
    return mapa


def _ano_do_titulo(linhas: list[list[str]]) -> int | None:
    for linha in linhas:
        m = re.search(r"\b(20\d{2})\b", " ".join(linha))
        if m:
            return int(m.group(1))
    return None


def _data(valor: str, ano: int) -> date | None:
    v = (valor or "").strip()
    m = re.fullmatch(r"(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?", v)
    if m:
        d, mes, a = int(m.group(1)), int(m.group(2)), m.group(3)
        a = int(a) + (2000 if a and len(a) == 2 else 0) if a else ano
        try:
            return date(a, mes, d)
        except ValueError:
            return None
    m = re.fullmatch(r"(\d{4})-(\d{2})-(\d{2})(?:[ T].*)?", v)
    if m:
        try:
            return date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except ValueError:
            return None
    return None


def _canal(valor: str) -> str:
    n = _norm(valor)
    if "mail" in n:
        return "Email"
    if "whats" in n:
        return "WhatsApp"
    if n == "sms":
        return "SMS"
    if n == "rcs":
        return "RCS"
    return (valor or "").strip()


def _direcionamento(valor: str) -> str:
    n = _norm(valor)
    site = "site" in n or "e-comm" in n or "ecomm" in n
    loja = "loja" in n
    if "retirada" in n and site:
        return "E-comm"
    if site and loja:
        return "E-comm+Loja"
    if site:
        return "E-comm"
    if loja:
        return "Loja"
    return (valor or "").strip()


def _status(valor: str) -> str:
    n = _norm(valor)
    for chave, rotulo in (("cancel", "Cancelada"), ("planej", "Planejada"), ("briefing", "Briefing Enviado"),
                          ("program", "Programada"), ("finaliz", "Finalizada")):
        if chave in n:
            return rotulo
    return (valor or "").strip() or "Planejada"


def chave_evento(data_iso: str, canal: str, campanha: str) -> str:
    """Identifica a mesma campanha no calendário (para não importar duas vezes)."""
    return "|".join([data_iso, _norm(_canal(canal)), _norm(campanha)])


def ler_planejamento(conteudo: bytes, nome: str, ano: int | None = None) -> dict[str, Any]:
    linhas = _ler_linhas(conteudo, nome)
    i_cab = _achar_cabecalho(linhas)
    mapa = _mapear(linhas[i_cab])
    if "data" not in mapa or "canal" not in mapa:
        raise PlanilhaInvalida("A planilha precisa das colunas Data e Canal")
    ano_usado = ano or _ano_do_titulo(linhas[:i_cab]) or date.today().year

    def campo(linha: list[str], nome_campo: str) -> str:
        i = mapa.get(nome_campo)
        return linha[i].strip() if i is not None and i < len(linha) else ""

    eventos: list[dict[str, Any]] = []
    ignoradas = 0
    for n_linha, linha in enumerate(linhas[i_cab + 1:], start=i_cab + 2):
        if not any(c.strip() for c in linha):
            continue
        d = _data(campo(linha, "data"), ano_usado)
        if d is None:
            ignoradas += 1  # total, rodapé ou data inválida
            continue
        eventos.append({
            "linha": n_linha,
            "data": d.isoformat(),
            "horario": campo(linha, "horario").replace("—", "").strip(),
            "canal": _canal(campo(linha, "canal")),
            "campanha": campo(linha, "campanha"),
            "publico": campo(linha, "publico"),
            "direcionamento": _direcionamento(campo(linha, "direcionamento")),
            "produto": campo(linha, "produto"),
            "observacao": campo(linha, "observacao"),
            "status": _status(campo(linha, "status")),
            "emarsys": campo(linha, "emarsys"),
        })
    colunas = {c: linhas[i_cab][i] for c, i in mapa.items()}
    return {"ano": ano_usado, "eventos": eventos, "ignoradas": ignoradas, "colunas": colunas}
