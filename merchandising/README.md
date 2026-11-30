# Portal Merchandising

Portal do time de merchandising. Mesma stack do portal CRM (FastAPI + React/Vite + BigQuery),
mas é um serviço separado no Render (projeto **Merchandising**, instância gratuita).

## Render — Web Service

| Campo | Valor |
|---|---|
| Repository | o mesmo do portal CRM |
| Branch | `main` |
| Root Directory | `merchandising` |
| Runtime | Python 3 |
| Build Command | `pip install -r requirements.txt && cd frontend && npm ci && npm run build` |
| Start Command | `bash start.sh` |
| Instance Type | Free |
| Health Check Path | `/health` |

Variáveis de ambiente:

| Variável | Valor |
|---|---|
| `PYTHON_VERSION` | `3.11.9` |
| `BQ_PROJECT` | `base-vendas-496714` |
| `BQ_DATASET` | `merchandising` |
| `GOOGLE_SERVICE_ACCOUNT` | JSON da conta de serviço (uma linha) |
| `ADMIN_USER` / `ADMIN_PASSWORD` | login do administrador fixo |

No serviço do **portal CRM**, em *Settings → Build & Deploy → Build Filters*, adicione
`merchandising/**` em **Ignored Paths**, para que mudanças aqui não redeployem o CRM.

## Usuários

- O admin fixo (`ADMIN_USER`) sempre entra, mesmo se o BigQuery estiver fora.
- Os demais usuários são criados na aba **Usuários** e ficam na tabela
  `<BQ_PROJECT>.<BQ_DATASET>.usuarios` (criada sozinha no primeiro uso).
  Nada fica em disco: a instância gratuita do Render apaga o disco a cada deploy.

## Instância gratuita

Ela "dorme" após ~15 min sem acesso; o primeiro acesso depois disso leva ~1 min.
Se incomodar, troque para uma instância paga em *Settings → Instance Type* (sem mudar código).

## Rodar localmente

```bash
cp .env.example .env   # preencha
set -a; source .env; set +a
python server.py                    # API em :8001
cd frontend && npm install && npm run dev   # tela em :5174
```

## Criar uma aba nova

1. Crie a página em `frontend/src/pages/`.
2. Acrescente em `ABAS` no `frontend/src/App.jsx`.
3. Crie as rotas `/api/...` em `backend/app.py` (ou num módulo novo em `backend/`).
