"""Fase 2 das respostas de WhatsApp: resposta automática pela Sinch e descadastro.

Quando chega uma resposta (webhook, ver routes/whatsapp_respostas.py), depois de
gravar, o portal decide se responde, conforme a configuração da tela Adm >
Respostas de WhatsApp:

- tudo nasce desligado; com "números de teste" preenchidos, só eles recebem;
- no máximo uma resposta automática por pessoa a cada `intervalo_horas`
  (a confirmação de descadastro tem o próprio limite), o que também evita
  conversa em loop com robôs de atendimento de outras empresas;
- o texto é livre (sem template): o WhatsApp permite nas 24 h depois que o
  cliente escreve, e a resposta sai na hora.

Descadastro: só quando a mensagem é claramente um pedido para sair. Com
"descadastrar na Emarsys" ligado, o portal procura o contato pelo celular (campo
37) e marca o "Conversational WhatsApp Opt-In" (campo 13504) com a opção de
"não". Se não achar o contato, não achar a opção ou a Emarsys recusar, fica na
lista de descadastros pendentes da tela, para fazer à mão.

Cada decisão (respondeu, pulou, descadastrou, erro) vai para
portal_crm.whatsapp_respostas_acoes.

Variáveis no Render: SINCH_PROJECT_ID, SINCH_KEY_ID, SINCH_KEY_SECRET
(chave de acesso do projeto) e, opcional, SINCH_REGION (padrão us).
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import sqlite3
import threading
import time
from datetime import datetime, timezone
from typing import Any

import requests
from google.cloud import bigquery

from backend.services import whatsapp_respostas as wr
from backend.services.agente_planilha import _cliente
from backend.services.omni_campanhas import tabela

log = logging.getLogger(__name__)

TABELA_ACOES = "whatsapp_respostas_acoes"
CAMPO_CELULAR = "37"
CAMPO_OPT_IN = "13504"  # Conversational WhatsApp Opt-In
_TIMEOUT_S = 20

# Categorias da fase 1 -> qual texto responde (botão e mídia usam o texto de "outro").
GRUPO = {"descadastro": "descadastro", "atendimento": "atendimento", "interesse": "interesse",
         "botao": "outro", "midia": "outro", "outro": "outro"}

PADRAO: dict[str, Any] = {
    "ativo": False,
    "numeros_teste": [],
    "intervalo_horas": 24,
    "descadastrar_emarsys": False,
    "link_atendimento": "",
    "link_site": "https://www.iplace.com.br",
    "respostas": {
        "descadastro": {
            "ativo": True,
            "texto": "Pronto! Você não vai mais receber nossas ofertas por aqui. Se mudar de ideia, é só falar com a gente.",
        },
        "atendimento": {
            "ativo": True,
            "texto": ("Olá! Este número só envia avisos e ofertas e não recebe respostas. "
                      "Para falar sobre pedidos, entregas, trocas e cancelamentos, chame nosso atendimento: {link_atendimento}"),
        },
        "interesse": {
            "ativo": True,
            "texto": ("Olá! Este número só envia ofertas e não recebe respostas. "
                      "Para comprar ou tirar dúvidas, acesse {link_site} ou fale com nosso time: {link_atendimento}"),
        },
        "outro": {
            "ativo": True,
            "texto": "Olá! Este número só envia avisos e ofertas e não recebe respostas. Para falar com a gente: {link_atendimento}",
        },
    },
}

_SCHEMA_ACOES = [
    bigquery.SchemaField("message_id", "STRING"),  # mensagem recebida que gerou a ação
    bigquery.SchemaField("momento", "TIMESTAMP"),
    bigquery.SchemaField("telefone", "STRING"),
    bigquery.SchemaField("categoria", "STRING"),
    bigquery.SchemaField("acao", "STRING"),  # respondido | pulado | descadastrado | descadastro_pendente | erro
    bigquery.SchemaField("detalhe", "STRING"),
    bigquery.SchemaField("contact_id", "STRING"),
    bigquery.SchemaField("sinch_message_id", "STRING"),
]
_estado = {"tabela_ok": False, "banco_ok": False}
_lock = threading.Lock()
_token: dict[str, Any] = {"valor": None, "expira": 0.0}
_opcao_nao: dict[str, Any] = {"valor": None, "em": 0.0}


# --- Configuração e controle local (SQLite no disco do Render, junto dos logins) ----

def _conexao() -> sqlite3.Connection:
    from backend.services.usuarios import DB_PATH

    conn = sqlite3.connect(DB_PATH, timeout=10)
    if not _estado["banco_ok"]:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS whatsapp_auto_config (chave TEXT PRIMARY KEY, valor TEXT NOT NULL,
                                                             atualizado_em TEXT, atualizado_por TEXT);
            CREATE TABLE IF NOT EXISTS whatsapp_auto_envios (tel_hash TEXT NOT NULL, grupo TEXT NOT NULL,
                                                             enviado_em REAL NOT NULL,
                                                             PRIMARY KEY (tel_hash, grupo));
            CREATE TABLE IF NOT EXISTS whatsapp_auto_processadas (message_id TEXT PRIMARY KEY, em REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS whatsapp_auto_log (id INTEGER PRIMARY KEY AUTOINCREMENT, em REAL NOT NULL,
                                                          message_id TEXT, telefone TEXT, categoria TEXT,
                                                          acao TEXT, detalhe TEXT, sinch_id TEXT);
        """)
        _estado["banco_ok"] = True
    return conn


def _mesclar(base: dict[str, Any], novo: dict[str, Any]) -> dict[str, Any]:
    saida = dict(base)
    for k, v in (novo or {}).items():
        if k in base and isinstance(base[k], dict) and isinstance(v, dict):
            saida[k] = _mesclar(base[k], v)
        elif k in base:
            saida[k] = v
    return saida


def config() -> dict[str, Any]:
    with _conexao() as conn:
        linha = conn.execute("SELECT valor, atualizado_em, atualizado_por FROM whatsapp_auto_config WHERE chave = 'config'").fetchone()
    salvo = json.loads(linha[0]) if linha else {}
    cfg = _mesclar(PADRAO, salvo)
    cfg["atualizado_em"], cfg["atualizado_por"] = (linha[1], linha[2]) if linha else (None, None)
    return cfg


def validar(cfg: dict[str, Any]) -> list[str]:
    erros = []
    for nome, r in cfg["respostas"].items():
        texto = str(r.get("texto") or "").strip()
        if r.get("ativo") and not texto:
            erros.append(f"A resposta de “{nome}” está ligada mas sem texto.")
        for link in ("link_atendimento", "link_site"):
            if r.get("ativo") and "{" + link + "}" in texto and not str(cfg.get(link) or "").strip():
                erros.append(f"A resposta de “{nome}” usa {{{link}}}, que está vazio.")
        if len(texto) > 1000:
            erros.append(f"A resposta de “{nome}” passa de 1000 caracteres.")
    try:
        horas = float(cfg.get("intervalo_horas"))
        if not 1 <= horas <= 24 * 30:
            erros.append("O intervalo entre respostas deve ficar entre 1 hora e 30 dias.")
    except (TypeError, ValueError):
        erros.append("Intervalo entre respostas inválido.")
    return erros


def salvar(novo: dict[str, Any], usuario: str) -> dict[str, Any]:
    cfg = _mesclar(PADRAO, novo)
    cfg["numeros_teste"] = sorted({wr.telefone(n) for n in (cfg.get("numeros_teste") or []) if len(wr.telefone(n)) >= 10})
    cfg["intervalo_horas"] = float(cfg.get("intervalo_horas") or 24)
    erros = validar(cfg)
    if erros:
        raise ValueError(" ".join(erros))
    with _conexao() as conn:
        conn.execute(
            "INSERT INTO whatsapp_auto_config (chave, valor, atualizado_em, atualizado_por) VALUES ('config', ?, ?, ?) "
            "ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor, atualizado_em = excluded.atualizado_em, "
            "atualizado_por = excluded.atualizado_por",
            (json.dumps(cfg, ensure_ascii=False), datetime.now(timezone.utc).isoformat(), usuario),
        )
    return config()


def credenciais_ok() -> bool:
    return all(os.getenv(v, "").strip() for v in ("SINCH_PROJECT_ID", "SINCH_KEY_ID", "SINCH_KEY_SECRET"))


def _hash(tel: str) -> str:
    return hashlib.sha256(f"wa:{tel}".encode()).hexdigest()


def _primeira_vez(message_id: str) -> bool:
    """A Sinch pode reenviar a mesma mensagem: só a primeira entrega é processada."""
    with _lock, _conexao() as conn:
        conn.execute("DELETE FROM whatsapp_auto_processadas WHERE em < ?", (time.time() - 7 * 86400,))
        try:
            conn.execute("INSERT INTO whatsapp_auto_processadas (message_id, em) VALUES (?, ?)", (message_id, time.time()))
            return True
        except sqlite3.IntegrityError:
            return False


def _pode_responder(tel: str, grupo: str, horas: float) -> bool:
    chave = "descadastro" if grupo == "descadastro" else "geral"
    with _lock, _conexao() as conn:
        linha = conn.execute("SELECT enviado_em FROM whatsapp_auto_envios WHERE tel_hash = ? AND grupo = ?",
                             (_hash(tel), chave)).fetchone()
    return not linha or time.time() - linha[0] >= horas * 3600


def _marcar_resposta(tel: str, grupo: str) -> None:
    chave = "descadastro" if grupo == "descadastro" else "geral"
    with _lock, _conexao() as conn:
        conn.execute("INSERT INTO whatsapp_auto_envios (tel_hash, grupo, enviado_em) VALUES (?, ?, ?) "
                     "ON CONFLICT(tel_hash, grupo) DO UPDATE SET enviado_em = excluded.enviado_em",
                     (_hash(tel), chave, time.time()))


# --- Sinch ------------------------------------------------------------------------------

def _token_sinch() -> str:
    if _token["valor"] and time.time() < _token["expira"] - 60:
        return _token["valor"]
    resp = requests.post("https://auth.sinch.com/oauth2/token", data={"grant_type": "client_credentials"},
                         auth=(os.environ["SINCH_KEY_ID"].strip(), os.environ["SINCH_KEY_SECRET"].strip()),
                         timeout=_TIMEOUT_S)
    if resp.status_code >= 400:
        raise RuntimeError(f"Sinch recusou a chave de acesso (HTTP {resp.status_code}): {resp.text[:200]}")
    dados = resp.json()
    _token.update(valor=dados["access_token"], expira=time.time() + float(dados.get("expires_in") or 3600))
    return _token["valor"]


def enviar_texto(identity: str, texto: str) -> str:
    """Manda texto livre pelo app da Sinch para o número (identity como a Sinch mandou)."""
    from backend.routes.whatsapp_respostas import APP_ID_PADRAO

    regiao = os.getenv("SINCH_REGION", "us").strip().lower() or "us"
    projeto = os.environ["SINCH_PROJECT_ID"].strip()
    corpo = {
        "app_id": os.getenv("SINCH_APP_ID", APP_ID_PADRAO).strip(),
        "recipient": {"identified_by": {"channel_identities": [{"channel": "WHATSAPP", "identity": identity}]}},
        "message": {"text_message": {"text": texto}},
        "channel_priority_order": ["WHATSAPP"],
    }
    resp = requests.post(f"https://{regiao}.conversation.api.sinch.com/v1/projects/{projeto}/messages:send",
                         json=corpo, headers={"Authorization": f"Bearer {_token_sinch()}"}, timeout=_TIMEOUT_S)
    if resp.status_code == 401:
        _token["valor"] = None
    if resp.status_code >= 400:
        raise RuntimeError(f"Sinch não aceitou o envio (HTTP {resp.status_code}): {resp.text[:300]}")
    return str(resp.json().get("message_id") or "")


# --- Emarsys (descadastro) ----------------------------------------------------------------

def _contatos_por_celular(identity: str) -> list[str]:
    from backend.services.emarsys_client import EmarsysClient

    digitos = "".join(c for c in str(identity) if c.isdigit())
    local = digitos[-11:]
    variantes = sorted({f"+{digitos}", digitos, local, f"+55{local}", f"55{local}"})
    linhas = EmarsysClient().get_contact_data(variantes, [CAMPO_CELULAR, CAMPO_OPT_IN], key_id=CAMPO_CELULAR)
    return sorted({str(l.get("id")) for l in linhas if isinstance(l, dict) and l.get("id")})


def _opcao_nao_opt_in() -> str:
    """Id da opção "não" do campo de opt-in de WhatsApp (lida da Emarsys, cache de 1 dia)."""
    if _opcao_nao["valor"] and time.time() - _opcao_nao["em"] < 86400:
        return _opcao_nao["valor"]
    from backend.services.emarsys_client import EmarsysClient

    opcoes = EmarsysClient()._request("GET", f"/field/{CAMPO_OPT_IN}/choice").get("data") or []
    for o in opcoes:
        rotulo = str(o.get("choice") or "").strip().lower()
        if rotulo in ("false", "no", "não", "nao", "opt-out", "optout"):
            _opcao_nao.update(valor=str(o["id"]), em=time.time())
            return _opcao_nao["valor"]
    raise RuntimeError(f"Não achei a opção 'não' no campo {CAMPO_OPT_IN}: {[o.get('choice') for o in opcoes]}")


def descadastrar(identity: str) -> list[str]:
    from backend.services.emarsys_client import EmarsysClient

    ids = _contatos_por_celular(identity)
    if not ids:
        raise LookupError("nenhum contato da Emarsys com esse celular")
    opcao = _opcao_nao_opt_in()
    cliente = EmarsysClient()
    for cid in ids:
        cliente._request("PUT", "/contact", json={"key_id": "id", "id": cid, CAMPO_OPT_IN: opcao})
    return ids


# --- Processamento ------------------------------------------------------------------------

_MAX_LOG_LOCAL = 300


def _registrar_local(linha: dict[str, Any], acao: str, detalhe: str, sinch_id: str) -> None:
    """Cópia no disco do portal (últimas ações), para a tela mostrar mesmo se o BigQuery falhar."""
    try:
        with _lock, _conexao() as conn:
            conn.execute("INSERT INTO whatsapp_auto_log (em, message_id, telefone, categoria, acao, detalhe, sinch_id) "
                         "VALUES (?, ?, ?, ?, ?, ?, ?)",
                         (time.time(), linha.get("message_id"), wr.mascarar(linha.get("telefone") or ""),
                          linha.get("categoria"), acao, (detalhe or "")[:500], sinch_id or None))
            conn.execute("DELETE FROM whatsapp_auto_log WHERE id <= (SELECT MAX(id) FROM whatsapp_auto_log) - ?",
                         (_MAX_LOG_LOCAL,))
    except Exception as exc:  # noqa: BLE001
        log.warning("whatsapp_auto: não gravei a ação no disco: %s", exc)


def ultimas_acoes(limite: int = 50) -> list[dict[str, Any]]:
    with _conexao() as conn:
        linhas = conn.execute("SELECT em, message_id, telefone, categoria, acao, detalhe, sinch_id FROM whatsapp_auto_log "
                              "ORDER BY id DESC LIMIT ?", (limite,)).fetchall()
    campos = ("em", "message_id", "telefone", "categoria", "acao", "detalhe", "sinch_id")
    saida = []
    for l in linhas:
        d = dict(zip(campos, l))
        d["momento"] = datetime.fromtimestamp(d.pop("em"), timezone.utc).isoformat()
        saida.append(d)
    return saida


def _registrar(linha: dict[str, Any], acao: str, detalhe: str = "", contact_id: str = "", sinch_id: str = "") -> None:
    # aparece no log do Render (sem o telefone completo)
    log.warning("whatsapp_auto: %s msg=%s cat=%s %s %s", acao, linha.get("message_id"), linha.get("categoria"),
                (detalhe or "")[:300], f"sinch={sinch_id}" if sinch_id else "")
    _registrar_local(linha, acao, detalhe, sinch_id)
    try:
        garantir_tabela_acoes()
        erros = _cliente().insert_rows_json(tabela(TABELA_ACOES), [{
            "message_id": linha["message_id"], "momento": datetime.now(timezone.utc).isoformat(),
            "telefone": linha.get("telefone"), "categoria": linha.get("categoria"), "acao": acao,
            "detalhe": detalhe[:500] or None, "contact_id": contact_id or None, "sinch_message_id": sinch_id or None,
        }], timeout=_TIMEOUT_S)
        if erros:
            log.warning("whatsapp_auto: BigQuery recusou a ação: %s", erros[:2])
    except Exception as exc:  # noqa: BLE001 - o registro não pode derrubar a resposta
        log.warning("whatsapp_auto: não registrei a ação %s: %s", acao, exc)


PREFIXO_TEXTO_ENVIADO = "auto:"


def _guardar_texto_enviado(message_id: str, texto: str) -> None:
    """Texto que mandamos, na mesma tabela (e com o mesmo prazo de 30 dias) do texto recebido,
    com o id "auto:<mensagem do cliente>". Serve para a consulta de conversa."""
    try:
        wr.garantir_tabelas()
        _cliente().insert_rows_json(
            tabela(wr.TABELA_TEXTO),
            [{"message_id": PREFIXO_TEXTO_ENVIADO + message_id, "recebido_em": datetime.now(timezone.utc).isoformat(),
              "texto": texto[:1000]}],
            row_ids=[PREFIXO_TEXTO_ENVIADO + message_id], timeout=_TIMEOUT_S,
        )
    except Exception as exc:  # noqa: BLE001 - não pode derrubar a resposta
        log.warning("whatsapp_auto: não guardei o texto enviado: %s", exc)


def decidir(linha: dict[str, Any], cfg: dict[str, Any]) -> tuple[str | None, str]:
    """(texto a enviar ou None, motivo). Não olha o limite por pessoa (ver processar)."""
    if not cfg.get("ativo"):
        return None, "respostas automáticas desligadas"
    teste = set(cfg.get("numeros_teste") or [])
    if teste and linha.get("telefone") not in teste:
        return None, "modo teste: número fora da lista"
    grupo = GRUPO.get(linha.get("categoria") or "outro", "outro")
    resposta = cfg["respostas"].get(grupo) or {}
    if not resposta.get("ativo"):
        return None, f"resposta de {grupo} desligada"
    texto = str(resposta.get("texto") or "")
    for link in ("link_atendimento", "link_site"):
        texto = texto.replace("{" + link + "}", str(cfg.get(link) or "").strip())
    return (texto.strip() or None), grupo


def processar(linha: dict[str, Any], identity: str) -> None:
    """Roda em segundo plano depois de gravar a resposta (não atrasa o 200 para a Sinch)."""
    try:
        _processar(linha, identity)
    except Exception as exc:  # noqa: BLE001 - erro inesperado: registra para aparecer na tela e no log
        log.exception("whatsapp_auto: falha inesperada em %s", linha.get("message_id"))
        _registrar(linha, "erro", detalhe=f"falha inesperada: {exc}")


def testar_envio(numero: str, usuario: str) -> dict[str, Any]:
    """Envio de teste pela tela: manda um texto fixo e devolve o id da Sinch ou o erro exato."""
    tel = wr.telefone(numero)
    if len(tel) < 10:
        raise ValueError("Número inválido: use DDD + número.")
    if not credenciais_ok():
        raise ValueError("Faltam SINCH_PROJECT_ID / SINCH_KEY_ID / SINCH_KEY_SECRET no Render.")
    linha = {"message_id": f"teste:{int(time.time())}", "telefone": tel, "categoria": "teste"}
    texto = "Teste de envio do portal CRM (resposta automática do WhatsApp)."
    try:
        sinch_id = enviar_texto(f"55{tel}", texto)
    except Exception as exc:  # noqa: BLE001
        _registrar(linha, "erro", detalhe=f"envio de teste por {usuario}: {exc}")
        raise RuntimeError(str(exc)) from exc
    _registrar(linha, "teste", detalhe=f"envio de teste por {usuario}", sinch_id=sinch_id)
    _guardar_texto_enviado(linha["message_id"], texto)
    return {"sinch_message_id": sinch_id}


def _processar(linha: dict[str, Any], identity: str) -> None:
    try:
        if not _primeira_vez(linha["message_id"]):
            return
        cfg = config()
    except Exception as exc:  # noqa: BLE001
        log.error("whatsapp_auto: falha ao ler configuração: %s", exc)
        return
    grupo = GRUPO.get(linha.get("categoria") or "outro", "outro")
    tel = linha.get("telefone") or ""
    em_teste = bool(cfg.get("numeros_teste"))
    no_alcance = cfg.get("ativo") and (not em_teste or tel in cfg["numeros_teste"])

    contact_id = ""
    if grupo == "descadastro":
        # Fora do alcance (desligado ou número fora da lista de teste) vai para a lista de pendentes.
        if not no_alcance:
            _registrar(linha, "descadastro_pendente", detalhe="respostas automáticas desligadas ou em teste")
        elif cfg.get("descadastrar_emarsys"):
            try:
                contact_id = ",".join(descadastrar(identity))
                _registrar(linha, "descadastrado", contact_id=contact_id)
            except Exception as exc:  # noqa: BLE001 - fica pendente para fazer à mão
                _registrar(linha, "descadastro_pendente", detalhe=str(exc))
        else:
            _registrar(linha, "descadastro_pendente", detalhe="descadastro automático desligado")

    texto, motivo = decidir(linha, cfg)
    if texto is None:
        if cfg.get("ativo"):
            _registrar(linha, "pulado", detalhe=motivo)
        return
    if not credenciais_ok():
        _registrar(linha, "erro", detalhe="faltam SINCH_PROJECT_ID / SINCH_KEY_ID / SINCH_KEY_SECRET no Render")
        return
    if not _pode_responder(tel, grupo, float(cfg.get("intervalo_horas") or 24)):
        _registrar(linha, "pulado", detalhe="já respondido no intervalo")
        return
    try:
        sinch_id = enviar_texto(identity, texto)
    except Exception as exc:  # noqa: BLE001
        log.error("whatsapp_auto: envio falhou para %s: %s", linha["message_id"], exc)
        _registrar(linha, "erro", detalhe=str(exc))
        return
    _marcar_resposta(tel, grupo)
    _guardar_texto_enviado(linha["message_id"], texto)
    _registrar(linha, "respondido", detalhe=grupo, contact_id=contact_id, sinch_id=sinch_id)


def garantir_tabela_acoes() -> None:
    if _estado["tabela_ok"]:
        return
    t = bigquery.Table(tabela(TABELA_ACOES), schema=_SCHEMA_ACOES)
    t.time_partitioning = bigquery.TimePartitioning(type_=bigquery.TimePartitioningType.DAY, field="momento")
    _cliente().create_table(t, exists_ok=True, timeout=_TIMEOUT_S)
    _estado["tabela_ok"] = True
