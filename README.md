# Plain-English Quant

Full-stack prototype:
- `frontend/`: Next.js + React + Tailwind CSS + Recharts
- `backend/`: FastAPI + pandas + yfinance + OpenAI

## Frontend setup

```bash
cd frontend
cp .env.example .env.local
npm install
npm run dev
```

Production build:

```bash
npm run build
npm run start
```

## Backend setup

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
uvicorn main:app --reload --port 8000
```

Production server:

```bash
gunicorn -k uvicorn.workers.UvicornWorker main:app --bind 0.0.0.0:${PORT:-8000}
```

## Required environment variables

Backend:
- `OPENAI_API_KEY`
- `OPENAI_MODEL` (optional, defaults to `gpt-5.4-mini`)
- `FRONTEND_ORIGINS`

Frontend:
- `BACKEND_URL`

## Suggested deployment split

- Frontend: Vercel
- Backend: Render, Railway, Fly.io, or another Python host

Set `BACKEND_URL` in the frontend deployment to your backend's public URL.

## Debugging connectivity

The browser now calls the Next.js proxy route at `/api/backtest`, not the Python server directly.

You can verify wiring with:

```bash
http://localhost:3000/api/health
```

That route checks whether the frontend can reach the backend URL configured in `BACKEND_URL`.
