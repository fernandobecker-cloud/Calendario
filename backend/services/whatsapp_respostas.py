"""Respostas dos clientes às campanhas de WhatsApp nativo da Emarsys (número na Sinch).

O Open Data da Emarsys só tem envio, entrega e leitura (conversation_*): o que o
cliente responde não chega lá. O app da Sinch ("iplace", região EUA, modo de
despacho) manda cada mensagem recebida (MESSAGE_INBOUND) para um webhook do
portal, ao lado dos webhooks que já existiam (Emarsys e Wavy), sem mexer neles.

Fase 1: só grava, não responde ninguém.

- portal_crm.whatsapp_respostas: uma linha por mensagem recebida (telefone,
  horário, tipo, categoria), sem o texto. Fica guardada.
- portal_crm.whatsapp_respostas_texto: o texto, numa tabela à parte que o
  BigQuery apaga sozinho depois de DIAS_TEXTO dias (pode ter dado pessoal).

A Sinch reenvia quando não recebe 200, então a mesma mensagem pode chegar mais de
uma vez: as consultas tiram as repetidas pelo id da mensagem.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import logging
import re
import unicodedata
from datetime import datetime, timezone
from typing import Any

from google.cloud import bigquery

from backend.services.agente_planilha import PlanilhaErroBQ, _cliente
from backend.services.omni_campanhas import tabela

log = logging.getLogger(__name__)

TABELA = "whatsapp_respostas"
TABELA_TEXTO = "whatsapp_respostas_texto"
DIAS_TEXTO = 30
_MAX_TEXTO = 1000
_TIMEOUT_S = 30

_SCHEMA = [
    bigquery.SchemaField("message_id", "STRING", mode="REQUIRED"),
    bigquery.SchemaField("recebido_em", "TIMESTAMP", mode="REQUIRED"),
    bigquery.SchemaField("telefone", "STRING"),  # só dígitos, últimos 11 (DDD + número)
    bigquery.SchemaField("tipo", "STRING"),  # texto | botao | midia | localizacao | outro
    bigquery.SchemaField("categoria", "STRING"),  # descadastro | atendimento | interesse | botao | midia | outro
    bigquery.SchemaField("responde_a", "STRING"),  # id (Sinch) da mensagem respondida, quando o cliente usa "responder"
    bigquery.SchemaField("app_id", "STRING"),
    bigquery.SchemaField("gravado_em", "TIMESTAMP"),
]
_SCHEMA_TEXTO = [
    bigquery.SchemaField("message_id", "STRING", mode="REQUIRED"),
    bigquery.SchemaField("recebido_em", "TIMESTAMP", mode="REQUIRED"),
    bigquery.SchemaField("texto", "STRING"),
]
_estado = {"ok": False}

CATEGORIAS = ("descadastro", "atendimento", "interesse", "botao", "midia", "outro")

# Palavras procuradas no texto sem acento e em minúsculas; a primeira categoria que bater vence.
_PALAVRAS = {
    "descadastro": [
        r"^(sair|parar|pare|para|stop|cancelar|cancela|remover|descadastrar|bloquear|chega)\W*$",
        r"\bnao (quero|desejo) (mais )?(receber|mensage)", r"\bpar[ae] de (mandar|enviar)",
        r"\bdescadastr", r"\bparar (de receber|promoc|mensag)", r"\bstop promotions\b", r"\bme (tira|tire|remov)", r"\bnao (me )?(mand|envi)", r"\bspam\b",
    ],
    "atendimento": [
        r"\batend(ente|imento)\b", r"\bfalar com\b", r"\bajuda\b", r"\bsuporte\b", r"\bhumano\b",
        r"\bmeu pedido\b", r"\bpedido\b", r"\bentrega\b", r"\brastre", r"\btroca\b", r"\bgarantia\b",
        r"\bnota fiscal\b", r"\breclam", r"\bproblema\b", r"\bdefeito\b", r"\breembolso\b", r"\bestorno\b",
        r"\bcancel", r"\bdevolu", r"\bbuyback\b", r"\btransito\b", r"\bcorreios\b", r"\btransportadora\b",
        r"\bencomenda\b", r"\bcomprei\b", r"\bminha compra\b", r"\bchegou\b", r"\bchegar\b", r"\bprazo\b",
        r"\bverificar\b", r"\bstatus\b", r"\bnao recebi\b", r"\bassistencia\b", r"\bconserto\b", r"\breparo\b",
        r"\bnf\b", r"\bboleto\b", r"\bpagamento\b", r"\bpix\b", r"\bretirada\b", r"\bretirar\b",
    ],
    "interesse": [
        r"\bquero\b", r"\bpreco\b", r"\bvalor\b", r"\bquanto\b", r"\blink\b", r"\bcomprar\b",
        r"\bdisponivel\b", r"\bparcel", r"\bdesconto\b", r"\bcupom\b", r"\bloja\b", r"\bendereco\b",
        r"\btem\b.*\?", r"\binteress",
    ],
}
_REGEX = {cat: [re.compile(p) for p in ps] for cat, ps in _PALAVRAS.items()}


class AssinaturaInvalida(ValueError):
    pass


def normalizar(texto: str) -> str:
    sem_acento = unicodedata.normalize("NFKD", texto).encode("ascii", "ignore").decode()
    return re.sub(r"\s+", " ", sem_acento.lower()).strip()


def categorizar(tipo: str, texto: str) -> str:
    if tipo == "botao":
        # botão de resposta rápida: o texto do botão pode ser um pedido de descadastro
        t = normalizar(texto)
        return "descadastro" if t and any(r.search(t) for r in _REGEX["descadastro"]) else "botao"
    if tipo in ("midia", "localizacao"):
        return "midia"
    t = normalizar(texto)
    if not t:
        return "outro"
    for cat in ("descadastro", "atendimento", "interesse"):
        if any(r.search(t) for r in _REGEX[cat]):
            return cat
    return "outro"


def telefone(identity: Any) -> str:
    """DDD + celular com 11 dígitos. O WhatsApp entrega muitos celulares brasileiros antigos
    sem o nono dígito (55 + DDD + 8 dígitos); aqui ele é recolocado para o número bater com a
    lista de teste e com a base."""
    digitos = re.sub(r"\D", "", str(identity or ""))
    if len(digitos) in (12, 13) and digitos.startswith("55"):
        digitos = digitos[2:]
    if len(digitos) == 10 and digitos[2] in "6789":
        digitos = digitos[:2] + "9" + digitos[2:]
    return digitos[-11:]


def conferir_assinatura(corpo: bytes, headers: Any, segredo: str) -> None:
    """Assinatura dos webhooks da Conversation API da Sinch: HMAC-SHA256 (base64) de
    corpo + "." + nonce + "." + timestamp, com o segredo cadastrado no webhook."""
    assinatura = headers.get("x-sinch-webhook-signature") or ""
    nonce = headers.get("x-sinch-webhook-signature-nonce") or ""
    momento = headers.get("x-sinch-webhook-signature-timestamp") or ""
    if not (assinatura and nonce and momento):
        raise AssinaturaInvalida("sem cabeçalhos de assinatura")
    dados = corpo + b"." + nonce.encode() + b"." + momento.encode()
    esperada = base64.b64encode(hmac.new(segredo.encode(), dados, hashlib.sha256).digest()).decode()
    if not hmac.compare_digest(esperada, assinatura.strip()):
        raise AssinaturaInvalida("assinatura não confere")


def _momento(valor: Any) -> str:
    try:
        return datetime.fromisoformat(str(valor).replace("Z", "+00:00")).astimezone(timezone.utc).isoformat()
    except (TypeError, ValueError):
        return datetime.now(timezone.utc).isoformat()


def extrair(evento: dict[str, Any]) -> dict[str, Any] | None:
    """Mensagem recebida (MESSAGE_INBOUND) de WhatsApp -> linha; qualquer outro evento -> None."""
    msg = evento.get("message") if isinstance(evento, dict) else None
    if not isinstance(msg, dict) or msg.get("direction") != "TO_APP":
        return None
    canal = msg.get("channel_identity") or {}
    if str(canal.get("channel") or "").upper() != "WHATSAPP" or not msg.get("id"):
        return None
    conteudo = msg.get("contact_message") or {}
    texto, tipo = "", "outro"
    if "text_message" in conteudo:
        tipo, texto = "texto", str((conteudo["text_message"] or {}).get("text") or "")
    elif "choice_response_message" in conteudo:
        tipo = "botao"
        texto = str((conteudo["choice_response_message"] or {}).get("postback_data") or "")
    elif "media_message" in conteudo or "media_card_message" in conteudo:
        tipo = "midia"
        texto = str((conteudo.get("media_card_message") or {}).get("caption") or "")
    elif "location_message" in conteudo:
        tipo = "localizacao"
    elif "fallback_message" in conteudo:
        texto = str((conteudo["fallback_message"] or {}).get("raw_message") or "")[:200]
    contexto = conteudo.get("reply_to") or conteudo.get("context") or {}
    return {
        "message_id": str(msg["id"]),
        "recebido_em": _momento(msg.get("accept_time") or evento.get("event_time") or evento.get("accepted_time")),
        "telefone": telefone(canal.get("identity")),
        "tipo": tipo,
        "categoria": categorizar(tipo, texto),
        "responde_a": str(contexto.get("message_id") or "") or None,
        "app_id": str(evento.get("app_id") or canal.get("app_id") or "") or None,
        "texto": texto[:_MAX_TEXTO],
        # número completo como a Sinch mandou: só para responder, não é gravado (gravar usa o schema)
        "identity": str(canal.get("identity") or ""),
    }


def garantir_tabelas() -> None:
    if _estado["ok"]:
        return
    cliente = _cliente()
    t = bigquery.Table(tabela(TABELA), schema=_SCHEMA)
    t.time_partitioning = bigquery.TimePartitioning(type_=bigquery.TimePartitioningType.DAY, field="recebido_em")
    t.clustering_fields = ["categoria"]
    cliente.create_table(t, exists_ok=True, timeout=_TIMEOUT_S)
    tt = bigquery.Table(tabela(TABELA_TEXTO), schema=_SCHEMA_TEXTO)
    tt.time_partitioning = bigquery.TimePartitioning(
        type_=bigquery.TimePartitioningType.DAY, field="recebido_em",
        expiration_ms=DIAS_TEXTO * 24 * 3600 * 1000,
    )
    cliente.create_table(tt, exists_ok=True, timeout=_TIMEOUT_S)
    _estado["ok"] = True


def gravar(linha: dict[str, Any]) -> None:
    """Grava a resposta (e o texto à parte). Erro -> PlanilhaErroBQ, para a rota devolver 500
    e a Sinch tentar de novo."""
    agora = datetime.now(timezone.utc).isoformat()
    registro = {c.name: linha.get(c.name) for c in _SCHEMA}
    registro["gravado_em"] = agora
    try:
        garantir_tabelas()
        cliente = _cliente()
        erros = cliente.insert_rows_json(tabela(TABELA), [registro], row_ids=[linha["message_id"]],
                                         timeout=_TIMEOUT_S)
        if not erros and linha.get("texto"):
            erros = cliente.insert_rows_json(
                tabela(TABELA_TEXTO),
                [{"message_id": linha["message_id"], "recebido_em": linha["recebido_em"], "texto": linha["texto"]}],
                row_ids=[linha["message_id"]], timeout=_TIMEOUT_S,
            )
    except PlanilhaErroBQ:
        raise
    except Exception as exc:
        raise PlanilhaErroBQ(f"Falha ao gravar resposta de WhatsApp: {exc}") from exc
    if erros:
        raise PlanilhaErroBQ(f"BigQuery recusou a resposta de WhatsApp: {erros[:2]}")


def mascarar(tel: str) -> str:
    tel = str(tel or "")
    if len(tel) < 8:
        return "—"
    return f"({tel[:2]}) •••••-{tel[-4:]}" if len(tel) >= 10 else f"•••-{tel[-4:]}"
