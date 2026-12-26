# Meridian API (NestJS)

Backend de producto de Meridian. **NestJS** es dueño de la API pública, auth, ingesta de datos
(Binance + RSS) y persistencia; **Python** (`../quant-engine`) es el motor quant/ML (Fase 1 y Fase 2)
y corre como servicio interno detrás de un proxy.

```
Cliente web/móvil ──▶ NestJS :8000 (público)
                         ├─ /api/v1/auth/*        auth + JWT (compatible con Python)
                         ├─ /api/v1/market/*      Binance/Yahoo + upsert de velas en PostgreSQL
                         ├─ /api/v1/ml/news*      RSS -> tabla News en PostgreSQL
                         └─ /api/v1/quant/*, /api/v1/ws/*  ──proxy──▶ Python :8001 (solo 127.0.0.1)
                                                                        ├─ Fase 1: ecuaciones, scorer, predictor, series, WS
                                                                        └─ Fase 2: ML (lee velas/News de PostgreSQL)

PostgreSQL (schema quant_engine) ◀── escritura: NestJS (Candle, News, User) y Python (ML: Model/Prediction)
```

## Responsabilidades
| Servicio | Dueño de |
|---|---|
| **NestJS `api`** | Auth/usuarios, Google OAuth, market (símbolos, tickers, futuros, acciones, velas), ingesta de noticias RSS (`News`), proxy `/quant` + WS, health |
| **Python `quant-engine`** | Fase 1: ecuaciones (EMA/RSI/ATR/soportes), scorer, predictor, series, WS screener · Fase 2: features/labels/training/backtest (consume PostgreSQL) |

Tablas: `User`, `Candle`, `News` las escribe NestJS; Python lee `Candle`/`News` directamente de
PostgreSQL. La API pública no expone Python: todo pasa por NestJS (HTTP y WebSocket).

## Endpoints públicos (v1)
- `POST /api/v1/auth/register`, `POST /login`, `GET /me`, `GET /config`, `POST /dev-login`, `GET /google`, `GET /google/callback`
- `GET /api/v1/market/symbols|tickers|futures|stocks`, `GET /candles`, `POST /candles/fetch`
- `GET /api/v1/ml/news`, `GET /api/v1/ml/news/features`, `GET /api/v1/ml/sentiment`
- `GET /api/v1/health`
- Proxy a Python: `GET /api/v1/quant/score/:symbol`, `/screener`, `/series/:symbol`, `/predict/:symbol`, `/predict/:symbol/auto`, WS `/api/v1/ws/screener?interval=`

JWT: HS256 con `JWT_SECRET`; los tokens y hashes PBKDF2 son compatibles con el backend Python anterior
(no hace falta re-login).

## Configuración
Copiá `.env.example` a `.env`. Variables clave:
- `API_PORT=8000`, `QUANT_SERVICE_URL=http://127.0.0.1:8001`
- `DATABASE_URL` (schema `quant_engine`), `JWT_SECRET`, `TOKEN_TTL_HOURS`, `CORS_ORIGINS`, `FRONTEND_URL`
- `GOOGLE_CLIENT_ID/SECRET/REDIRECT_URI`, `APP_ENV=production|dev`, `DEV_ADMIN_*`
- `NEWS_REFRESH_MS=300000` (ingesta RSS en segundo plano)

## Desarrollo local
```bash
# 1) Motor quant/ML (Python) en 8001 (con túnel a la DB de desarrollo)
cd ../quant-engine && API_PORT=8001 .venv/bin/python scripts/run_api.py

# 2) API NestJS en 8000
cd ../api
npm install
npm run prisma:generate   # usa prisma/schema.prisma contra node_modules/@prisma/client
npm run build
API_PORT=8000 node dist/main.js
```
El frontend (`http://localhost:3000`) y la app móvil siguen apuntando a `http://localhost:8000`.

## Producción (servidor)
- `~/meridian/api`: código NestJS + `dist/` + `.env` (mismas claves que `~/meridian/backend/.env` + `API_PORT=8000`, `QUANT_SERVICE_URL=http://127.0.0.1:8001`).
- `~/meridian/backend`: Python con `API_PORT=8001` (solo escucha 127.0.0.1).
- PM2: `meridian-api` (NestJS :8000) y `meridian-quant` (Python :8001). Caddy y cloudflared apuntan a `:8000`.
- `ecosystem.config.js` incluido para PM2.

## Esquema
`prisma/schema.prisma` es copia del schema compartido (generator `prisma-client-js`). La tabla `News`
se crea con `prisma/news_table.sql` (`CREATE TABLE IF NOT EXISTS`); el resto ya existe en la DB.
