# AWS Deployment Guide (Amplify + App Runner)

This repo is a monorepo:
- Frontend: `client` (React/Vite)
- Backend API: `server` (Node/Express)

Use:
- **AWS Amplify Hosting** for frontend.
- **AWS App Runner** for backend API container.

Do **not** run frontend + backend as one runtime process in Amplify Hosting.

---

## 1) Frontend deploy (Amplify Hosting via GitHub)

1. In AWS Amplify Console, create a new app from GitHub.
2. Select your repo and branch.
3. Amplify will use root `amplify.yml` (already added).
4. Add environment variable in Amplify:
   - `VITE_API_BASE=https://<your-app-runner-service-url>`
5. Save and deploy.

`amplify.yml` is configured to:
- build from `client`
- run `npm ci && npm run build`
- publish `client/dist`

---

## 2) Backend deploy (App Runner via GitHub + Dockerfile)

1. Open **AWS App Runner** → Create service.
2. Source: GitHub repository.
3. Branch: same branch as frontend.
4. Source directory: `server`.
5. Build type: **Dockerfile** (`server/Dockerfile` already added).
6. Port: `8080`.
7. Set runtime env vars (minimum):
   - `PORT=8080`
   - `HOST=0.0.0.0`
   - `TT_ACCOUNT_NUMBER`
   - `TT_REFRESH_TOKEN`
   - `TT_CLIENT_SECRET`
8. If SMTP alerts are needed:
   - `ALERT_EMAIL_ENABLED=true`
   - `ALERT_EMAIL_SMTP_HOST=smtp.gmail.com`
   - `ALERT_EMAIL_SMTP_PORT=587`
   - `ALERT_EMAIL_SMTP_USERNAME=<smtp-username>`
   - `ALERT_EMAIL_SMTP_PASSWORD=<smtp-password>`
   - `ALERT_EMAIL_TO=<recipient>`
9. Deploy service and copy the App Runner URL.
10. Put that URL into Amplify env var `VITE_API_BASE`.

---

## 3) Secret management (required)

Do not store secrets in code or `.env` in GitHub.

Recommended:
- Store secrets in **AWS Secrets Manager**.
- Inject them as environment variables in App Runner.

Sensitive values:
- `TT_REFRESH_TOKEN`
- `TT_CLIENT_SECRET`
- `TT_ACCESS_TOKEN` (if used)
- `TT_PASSWORD` (if legacy login is enabled)
- `ALERT_EMAIL_SMTP_PASSWORD`
- `OPENAI_API_KEY`
- `MASSIVE_API_KEY` / `POLYGON_API_KEY`

---

## 4) Local files added for deployment

- `amplify.yml` (frontend build/publish)
- `client/.env.example`
- `server/.env.example`
- `server/Dockerfile`
- `server/.dockerignore`

---

## 5) Health checks after deploy

Backend:
- `GET https://<app-runner-url>/api/health` should return `{ "status": "ok" }`.

Frontend:
- Open Amplify URL and verify:
  - report fetch works
  - SMTP status endpoint loads
  - no CORS/network errors

---

## 6) CORS note

Server currently uses permissive CORS (`cors()`).
For production hardening, restrict origins using `CORS_ORIGIN`.
