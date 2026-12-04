"""Logins individuais do portal (um por pessoa), guardados em SQLite no disco do Render.

- Banco: AUTH_DB_PATH, ou /var/data/portal_usuarios.db quando o disco do Render
  existe, ou portal_usuarios.db na raiz do projeto (uso local).
- Senha: só o hash PBKDF2 (nunca a senha em si).
- Sessão: no login o servidor devolve um token aleatório; o navegador manda
  "Authorization: Bearer <token>" e a senha não trafega mais a cada clique.
  No banco fica só o SHA-256 do token.
- Forma de entrar (coluna metodo): "teams" = código de 6 dígitos enviado no chat
  do Teams (fluxo do Workflows em TEAMS_WEBHOOK_SENHA), sem senha; "senha" = senha
  própria (pessoas de fora, sem Teams corporativo).
- Os logins fixos das variáveis de ambiente (AUTH_USERNAME...) continuam valendo,
  como acesso de emergência e durante a migração. Quem confere esses logins é o
  server.py; aqui só se cria a sessão para eles.
"""

from __future__ import annotations

import hashlib
import os
import re
import secrets
import sqlite3
import threading
import time
import json
import logging
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import requests

log = logging.getLogger(__name__)

ROOT_DIR = Path(__file__).resolve().parent.parent.parent

# Abas que um perfil pode liberar (as do admin — Adm, Emarsys etc. — ficam só para admin).
ABAS = (
    ("resultado-geral", "Resultado Geral"),
    ("resultados-npi", "Resultados NPI"),
    ("sac-disparos", "Últimos Disparos (SAC)"),
    ("calendario", "Calendário"),
    ("projetos", "Projetos"),
)
# Perfis que já existiam fixos no código; viram perfis editáveis com as mesmas abas de antes.
_PERFIS_INICIAIS = (
    ("user", "Usuário", ["resultado-geral", "resultados-npi", "calendario", "projetos"]),
    ("comercial", "Comercial", ["resultado-geral", "resultados-npi"]),
    ("sac", "SAC", ["sac-disparos"]),
)
SENHA_MIN = 8
SESSAO_HORAS = 12
METODOS = ("teams", "senha")
CODIGO_MINUTOS = 10
CODIGO_MAX_TENTATIVAS = 5

# Bloqueio de tentativas: 5 erros seguidos no mesmo login travam por 10 minutos.
_MAX_ERROS = 5
_BLOQUEIO_S = 10 * 60
_erros: dict[str, list[float]] = {}
_erros_lock = threading.Lock()


def _caminho_banco() -> Path:
    env = os.getenv("AUTH_DB_PATH", "").strip()
    if env:
        return Path(env).expanduser()
    disco = Path("/var/data")
    if disco.is_dir() and os.access(disco, os.W_OK):
        return disco / "portal_usuarios.db"
    return ROOT_DIR / "portal_usuarios.db"


DB_PATH = _caminho_banco()


def _conexao() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    return conn


def _agora() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def iniciar() -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with _conexao() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS usuarios (
                login TEXT PRIMARY KEY,
                nome TEXT NOT NULL,
                email TEXT NOT NULL DEFAULT '',
                perfil TEXT NOT NULL,
                auditoria INTEGER NOT NULL DEFAULT 0,
                ativo INTEGER NOT NULL DEFAULT 1,
                senha_hash TEXT NOT NULL,
                trocar_senha INTEGER NOT NULL DEFAULT 1,
                criado_em TEXT NOT NULL,
                criado_por TEXT NOT NULL DEFAULT '',
                ultimo_acesso TEXT,
                metodo TEXT NOT NULL DEFAULT 'teams' CHECK (metodo IN ('teams', 'senha'))
            );
            CREATE TABLE IF NOT EXISTS codigos (
                login TEXT NOT NULL,
                codigo_hash TEXT NOT NULL,
                criado_em TEXT NOT NULL,
                expira_em TEXT NOT NULL,
                tentativas INTEGER NOT NULL DEFAULT 0,
                usado INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_codigos_login ON codigos (login);
            CREATE TABLE IF NOT EXISTS sessoes (
                token_hash TEXT PRIMARY KEY,
                login TEXT NOT NULL,
                origem TEXT NOT NULL,          -- 'banco' ou 'fixo' (login das variáveis de ambiente)
                perfil_fixo TEXT,              -- perfil do login fixo (para 'banco' vem da tabela usuarios)
                criada_em TEXT NOT NULL,
                expira_em TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_sessoes_login ON sessoes (login);
            CREATE TABLE IF NOT EXISTS perfis (
                id TEXT PRIMARY KEY,
                nome TEXT NOT NULL UNIQUE COLLATE NOCASE,
                abas TEXT NOT NULL DEFAULT '[]',
                edita_calendario INTEGER NOT NULL DEFAULT 0,
                criado_em TEXT NOT NULL
            );
            """
        )
        _migrar_usuarios_sem_check(conn)
        for pid, nome, abas in _PERFIS_INICIAIS:
            conn.execute(
                "INSERT OR IGNORE INTO perfis (id, nome, abas, edita_calendario, criado_em) VALUES (?, ?, ?, 0, ?)",
                (pid, nome, json.dumps(abas), _iso(_agora())),
            )


def _migrar_usuarios_sem_check(conn: sqlite3.Connection) -> None:
    """A 1a versão da tabela usuarios limitava o perfil a 4 valores (CHECK); perfis agora são livres."""
    row = conn.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'usuarios'").fetchone()
    if not row or "CHECK (perfil IN" not in row[0]:
        return
    novo_sql = re.sub(r"perfil TEXT NOT NULL CHECK \(perfil IN \([^)]*\)\)", "perfil TEXT NOT NULL", row[0])
    novo_sql = novo_sql.replace("CREATE TABLE usuarios", "CREATE TABLE usuarios_novo", 1)
    colunas = ", ".join(r[1] for r in conn.execute("PRAGMA table_info(usuarios)").fetchall())
    conn.commit()
    conn.execute("BEGIN")
    conn.execute(novo_sql)
    conn.execute(f"INSERT INTO usuarios_novo ({colunas}) SELECT {colunas} FROM usuarios")
    conn.execute("DROP TABLE usuarios")
    conn.execute("ALTER TABLE usuarios_novo RENAME TO usuarios")
    conn.execute("COMMIT")


# ---------------------------------------------------------------- senha ----

def hash_senha(senha: str) -> str:
    salt = os.urandom(16)
    iteracoes = 200_000
    digest = hashlib.pbkdf2_hmac("sha256", senha.encode("utf-8"), salt, iteracoes)
    return f"pbkdf2_sha256${iteracoes}${salt.hex()}${digest.hex()}"


def confere_senha(senha: str, senha_hash: str) -> bool:
    try:
        algoritmo, iteracoes, salt_hex, digest_hex = senha_hash.split("$", maxsplit=3)
        if algoritmo != "pbkdf2_sha256":
            return False
        candidato = hashlib.pbkdf2_hmac("sha256", senha.encode("utf-8"), bytes.fromhex(salt_hex), int(iteracoes))
        return secrets.compare_digest(candidato, bytes.fromhex(digest_hex))
    except (ValueError, TypeError):
        return False


def senha_provisoria() -> str:
    # Sem caracteres que se confundem (0/O, 1/l/I).
    alfabeto = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789"
    return "".join(secrets.choice(alfabeto) for _ in range(10))


def valida_senha_nova(senha: str) -> str | None:
    if len(senha) < SENHA_MIN:
        return f"A senha precisa ter ao menos {SENHA_MIN} caracteres."
    if senha.isdigit() or senha.isalpha():
        return "Use letras e números na senha."
    return None


# ----------------------------------------------------------- tentativas ----

def bloqueado(chave: str) -> bool:
    with _erros_lock:
        recentes = [t for t in _erros.get(chave, []) if time.time() - t < _BLOQUEIO_S]
        _erros[chave] = recentes
        return len(recentes) >= _MAX_ERROS


def registra_erro(chave: str) -> None:
    with _erros_lock:
        _erros.setdefault(chave, []).append(time.time())


def limpa_erros(chave: str) -> None:
    with _erros_lock:
        _erros.pop(chave, None)


# ------------------------------------------------------------- usuários ----

def _publico(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "login": row["login"],
        "nome": row["nome"],
        "email": row["email"],
        "perfil": row["perfil"],
        "auditoria": bool(row["auditoria"]),
        "ativo": bool(row["ativo"]),
        "trocar_senha": bool(row["trocar_senha"]),
        "criado_em": row["criado_em"],
        "criado_por": row["criado_por"],
        "ultimo_acesso": row["ultimo_acesso"],
        "metodo": row["metodo"],
    }


def buscar(login: str) -> sqlite3.Row | None:
    with _conexao() as conn:
        return conn.execute("SELECT * FROM usuarios WHERE login = ?", (login,)).fetchone()


def resolver_login(texto: str) -> str:
    """Aceita login ou e-mail na tela de entrada; devolve o login (minúsculo)."""
    texto = texto.strip().lower()
    if "@" not in texto:
        return texto
    with _conexao() as conn:
        rows = conn.execute("SELECT login FROM usuarios WHERE lower(email) = ? AND ativo = 1", (texto,)).fetchall()
    return rows[0]["login"] if len(rows) == 1 else texto


def listar() -> list[dict[str, Any]]:
    with _conexao() as conn:
        rows = conn.execute("SELECT * FROM usuarios ORDER BY ativo DESC, nome COLLATE NOCASE").fetchall()
    return [_publico(r) for r in rows]


def autenticar(login: str, senha: str) -> sqlite3.Row | None:
    """Usuário ativo do banco com essa senha, ou None."""
    row = buscar(login)
    if row is None or not row["ativo"] or row["metodo"] != "senha" or not confere_senha(senha, row["senha_hash"]):
        return None
    return row


def criar(login: str, nome: str, email: str, perfil: str, auditoria: bool, metodo: str,
          criado_por: str) -> str | None:
    """Cria o usuário. Com metodo "senha", gera e devolve a senha provisória (troca no 1º acesso)."""
    provisoria = senha_provisoria() if metodo == "senha" else None
    # Quem entra por código fica com um hash de senha que nunca confere.
    senha_hash = hash_senha(provisoria or secrets.token_urlsafe(32))
    with _conexao() as conn:
        conn.execute(
            "INSERT INTO usuarios (login, nome, email, perfil, auditoria, ativo, senha_hash, trocar_senha,"
            " criado_em, criado_por, metodo) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)",
            (login, nome, email, perfil, int(auditoria), senha_hash, int(provisoria is not None),
             _iso(_agora()), criado_por, metodo),
        )
    return provisoria


def atualizar(login: str, campos: dict[str, Any]) -> None:
    permitidos = {"nome", "email", "perfil", "auditoria", "ativo"}
    sets = {k: (int(v) if isinstance(v, bool) else v) for k, v in campos.items() if k in permitidos}
    if not sets:
        return
    with _conexao() as conn:
        conn.execute(
            f"UPDATE usuarios SET {', '.join(f'{k} = ?' for k in sets)} WHERE login = ?",
            (*sets.values(), login),
        )
        if campos.get("ativo") is False:
            conn.execute("DELETE FROM sessoes WHERE login = ? AND origem = 'banco'", (login,))


def nova_senha_provisoria(login: str) -> str:
    """Gera senha provisória (e passa a pessoa para o login com senha)."""
    provisoria = senha_provisoria()
    with _conexao() as conn:
        conn.execute(
            "UPDATE usuarios SET senha_hash = ?, trocar_senha = 1, metodo = 'senha' WHERE login = ?",
            (hash_senha(provisoria), login),
        )
        conn.execute("DELETE FROM sessoes WHERE login = ? AND origem = 'banco'", (login,))
    return provisoria


def trocar_senha(login: str, nova: str, token_atual: str | None) -> None:
    """Grava a senha nova e derruba as outras sessões da pessoa (mantém a atual)."""
    manter = _hash_token(token_atual) if token_atual else ""
    with _conexao() as conn:
        conn.execute(
            "UPDATE usuarios SET senha_hash = ?, trocar_senha = 0 WHERE login = ?",
            (hash_senha(nova), login),
        )
        conn.execute(
            "DELETE FROM sessoes WHERE login = ? AND origem = 'banco' AND token_hash != ?",
            (login, manter),
        )


def passar_para_teams(login: str) -> None:
    """Passa a pessoa para o login por código no Teams (a senha antiga deixa de valer)."""
    with _conexao() as conn:
        conn.execute(
            "UPDATE usuarios SET metodo = 'teams', trocar_senha = 0, senha_hash = ? WHERE login = ?",
            (hash_senha(secrets.token_urlsafe(32)), login),
        )
        conn.execute("DELETE FROM sessoes WHERE login = ? AND origem = 'banco'", (login,))


def admins_ativos() -> int:
    with _conexao() as conn:
        row = conn.execute("SELECT COUNT(*) FROM usuarios WHERE perfil = 'admin' AND ativo = 1").fetchone()
    return int(row[0])


# -------------------------------------------------------------- sessões ----

def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def criar_sessao(login: str, origem: str, perfil_fixo: str | None = None) -> str:
    token = secrets.token_urlsafe(32)
    agora = _agora()
    with _conexao() as conn:
        conn.execute("DELETE FROM sessoes WHERE expira_em < ?", (_iso(agora),))
        conn.execute(
            "INSERT INTO sessoes (token_hash, login, origem, perfil_fixo, criada_em, expira_em)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (_hash_token(token), login, origem, perfil_fixo, _iso(agora),
             _iso(agora + timedelta(hours=SESSAO_HORAS))),
        )
        if origem == "banco":
            conn.execute("UPDATE usuarios SET ultimo_acesso = ? WHERE login = ?", (_iso(agora), login))
    return token


def sessao(token: str) -> dict[str, Any] | None:
    """Dono da sessão: {login, perfil, nome, auditoria, trocar_senha, origem}, ou None se inválida."""
    with _conexao() as conn:
        s = conn.execute(
            "SELECT * FROM sessoes WHERE token_hash = ? AND expira_em > ?",
            (_hash_token(token), _iso(_agora())),
        ).fetchone()
        if s is None:
            return None
        if s["origem"] == "fixo":
            return {"login": s["login"], "perfil": s["perfil_fixo"], "nome": s["login"],
                    "auditoria": False, "trocar_senha": False, "origem": "fixo", "metodo": "senha"}
        u = conn.execute("SELECT * FROM usuarios WHERE login = ? AND ativo = 1", (s["login"],)).fetchone()
    if u is None:
        return None
    return {"login": u["login"], "perfil": u["perfil"], "nome": u["nome"], "auditoria": bool(u["auditoria"]),
            "trocar_senha": bool(u["trocar_senha"]), "origem": "banco", "metodo": u["metodo"]}


def encerrar_sessao(token: str) -> None:
    with _conexao() as conn:
        conn.execute("DELETE FROM sessoes WHERE token_hash = ?", (_hash_token(token),))


# ------------------------------------------------------ código no Teams ----

def teams_configurado() -> bool:
    return bool(os.getenv("TEAMS_WEBHOOK_SENHA", "").strip())


def enviar_teams(email: str, titulo: str, linhas: list[str], botao: tuple[str, str] | None = None) -> str | None:
    """Manda um cartão no chat do Teams da pessoa (botao = (texto, url) opcional). None se deu certo, ou o erro."""
    url = os.getenv("TEAMS_WEBHOOK_SENHA", "").strip()
    if not url:
        return "Envio pelo Teams não configurado (TEAMS_WEBHOOK_SENHA)."
    corpo = [{"type": "TextBlock", "text": titulo, "weight": "Bolder", "size": "Medium", "wrap": True}]
    corpo += [{"type": "TextBlock", "text": l, "wrap": True, "spacing": "Small"} for l in linhas]
    cartao = {"$schema": "http://adaptivecards.io/schemas/adaptive-card.json", "type": "AdaptiveCard",
              "version": "1.4", "body": corpo}
    if botao:
        cartao["actions"] = [{"type": "Action.OpenUrl", "title": botao[0], "url": botao[1]}]
    # O fluxo lê triggerBody()?['destinatario'] e triggerBody()?['cartao'] (o cartão vai como texto JSON).
    try:
        resp = requests.post(url, json={"destinatario": email, "cartao": json.dumps(cartao, ensure_ascii=False)},
                             timeout=15)
        if resp.status_code >= 300:
            return f"Teams respondeu {resp.status_code}: {resp.text[:200]}"
    except requests.RequestException as exc:
        return f"Falha ao chamar o fluxo do Teams: {exc}"
    return None


def pedir_codigo(login: str) -> str | None:
    """Gera e manda o código no Teams se o login for de uma pessoa ativa com login por código.

    Sempre "parece" ter dado certo para quem pede (não revela quais logins existem);
    devolve o erro interno (ou None) só para log.
    """
    row = buscar(login)
    if row is None or not row["ativo"] or row["metodo"] != "teams" or not row["email"]:
        return "login sem envio por Teams"
    agora = _agora()
    with _conexao() as conn:
        envios = conn.execute(
            "SELECT criado_em FROM codigos WHERE login = ? AND criado_em > ? ORDER BY criado_em DESC",
            (login, _iso(agora - timedelta(hours=1))),
        ).fetchall()
        if len(envios) >= 5:
            return "limite de 5 códigos por hora"
        if envios and envios[0]["criado_em"] > _iso(agora - timedelta(minutes=1)):
            return "limite de 1 código por minuto"
        codigo = f"{secrets.randbelow(1_000_000):06d}"
        conn.execute("UPDATE codigos SET usado = 1 WHERE login = ?", (login,))  # só o último vale
        conn.execute(
            "INSERT INTO codigos (login, codigo_hash, criado_em, expira_em) VALUES (?, ?, ?, ?)",
            (login, _hash_token(f"{login}:{codigo}"), _iso(agora), _iso(agora + timedelta(minutes=CODIGO_MINUTOS))),
        )
        conn.execute("DELETE FROM codigos WHERE criado_em < ?", (_iso(agora - timedelta(days=1)),))
    erro = enviar_teams(
        row["email"],
        f"Seu código de acesso ao Portal CRM: {codigo}",
        [f"Vale por {CODIGO_MINUTOS} minutos e só pode ser usado uma vez.",
         "Se não foi você que pediu, ignore esta mensagem."],
    )
    if erro:
        log.warning("Código de acesso não enviado para %s: %s", login, erro)
    return erro


def conferir_codigo(login: str, codigo: str) -> bool:
    """Confere o último código válido do login; erra 5 vezes e o código é invalidado."""
    agora = _iso(_agora())
    with _conexao() as conn:
        c = conn.execute(
            "SELECT rowid, codigo_hash, tentativas FROM codigos WHERE login = ? AND usado = 0 AND expira_em > ?"
            " ORDER BY criado_em DESC LIMIT 1",
            (login, agora),
        ).fetchone()
        if c is None:
            return False
        if secrets.compare_digest(c["codigo_hash"], _hash_token(f"{login}:{codigo.strip()}")):
            conn.execute("UPDATE codigos SET usado = 1 WHERE rowid = ?", (c["rowid"],))
            return True
        tentativas = c["tentativas"] + 1
        conn.execute("UPDATE codigos SET tentativas = ?, usado = ? WHERE rowid = ?",
                     (tentativas, int(tentativas >= CODIGO_MAX_TENTATIVAS), c["rowid"]))
    return False


def url_portal() -> str:
    return os.getenv("PORTAL_URL_PUBLICA", "https://calendario-39gp.onrender.com").rstrip("/")


def enviar_boas_vindas(login: str) -> str | None:
    """Mensagem de boas-vindas no Teams para quem entra por código. None se deu certo, ou o erro."""
    row = buscar(login)
    if row is None or row["metodo"] != "teams" or not row["email"]:
        return "Usuário sem login por código no Teams."
    primeiro_nome = (row["nome"] or "").split(" ")[0] or row["login"]
    return enviar_teams(
        row["email"],
        f"Bem-vindo(a) ao Portal CRM, {primeiro_nome}!",
        [f"Seu acesso foi criado. Login: {row['login']}",
         "Para entrar, digite o login e clique em Continuar: você recebe um código de 6 dígitos aqui no Teams. "
         "Não há senha."],
        botao=("Abrir o portal", url_portal()),
    )


# --------------------------------------------------------------- perfis ----

def _perfil_publico(row: sqlite3.Row) -> dict[str, Any]:
    return {"id": row["id"], "nome": row["nome"], "abas": json.loads(row["abas"] or "[]"),
            "edita_calendario": bool(row["edita_calendario"])}


def listar_perfis() -> list[dict[str, Any]]:
    with _conexao() as conn:
        rows = conn.execute("SELECT * FROM perfis ORDER BY nome COLLATE NOCASE").fetchall()
        contagem = dict(conn.execute(
            "SELECT perfil, COUNT(*) FROM usuarios WHERE ativo = 1 GROUP BY perfil").fetchall())
    return [{**_perfil_publico(r), "usuarios": int(contagem.get(r["id"], 0))} for r in rows]


def buscar_perfil(perfil_id: str) -> dict[str, Any] | None:
    with _conexao() as conn:
        row = conn.execute("SELECT * FROM perfis WHERE id = ?", (perfil_id,)).fetchone()
    return _perfil_publico(row) if row else None


def _limpa_abas(abas: list[str]) -> list[str]:
    return [k for k, _ in ABAS if k in set(abas)]  # na ordem do menu, só as válidas


def criar_perfil(nome: str, abas: list[str], edita_calendario: bool) -> str:
    pid = "p_" + secrets.token_hex(4)
    with _conexao() as conn:
        conn.execute(
            "INSERT INTO perfis (id, nome, abas, edita_calendario, criado_em) VALUES (?, ?, ?, ?, ?)",
            (pid, nome, json.dumps(_limpa_abas(abas)), int(edita_calendario), _iso(_agora())),
        )
    return pid


def atualizar_perfil(perfil_id: str, nome: str | None, abas: list[str] | None, edita_calendario: bool | None) -> None:
    sets: dict[str, Any] = {}
    if nome is not None:
        sets["nome"] = nome
    if abas is not None:
        sets["abas"] = json.dumps(_limpa_abas(abas))
    if edita_calendario is not None:
        sets["edita_calendario"] = int(edita_calendario)
    if not sets:
        return
    with _conexao() as conn:
        conn.execute(f"UPDATE perfis SET {', '.join(f'{k} = ?' for k in sets)} WHERE id = ?",
                     (*sets.values(), perfil_id))


def usuarios_no_perfil(perfil_id: str) -> list[str]:
    with _conexao() as conn:
        rows = conn.execute("SELECT nome FROM usuarios WHERE perfil = ? ORDER BY nome", (perfil_id,)).fetchall()
    return [r["nome"] for r in rows]


def excluir_perfil(perfil_id: str) -> None:
    with _conexao() as conn:
        conn.execute("DELETE FROM perfis WHERE id = ?", (perfil_id,))
