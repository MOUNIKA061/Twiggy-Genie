# Docker Setup & Containerization Guide

Twiggy Genie is containerized with multi-stage Dockerfiles for the backend (`@twiggy/server`) and frontend (`@twiggy/web`), orchestrated with [compose.yaml](../compose.yaml).

> **Local machine note:** Docker and Podman are **not** installed on this development laptop. That is why `npx supabase start` fails locally — and that is completely expected. All Docker builds and runtime tests run automatically on GitHub-hosted Linux runners via [docker.yml](../.github/workflows/docker.yml), while your daily development uses native `npm run dev` with Supabase Cloud.

## Key Concepts (Beginner-Friendly)

- **Docker Engine:** The background service that builds images and runs containers (preinstalled on GitHub-hosted `ubuntu-latest` runners, not required on your laptop).
- **Dockerfile:** The recipe of build steps (`docker/backend.Dockerfile`, `docker/frontend.Dockerfile`).
- **Docker Image:** The frozen, read-only package produced from a Dockerfile (`twiggy-genie-backend:local`, `twiggy-genie-frontend:local`).
- **Container:** A running instance of an image.
- **Multi-stage build:** Uses one stage with compilers/dev tools to build TypeScript/Vite, then copies only the small compiled output into a clean, non-root runtime image.

## How Our Monorepo Is Packaged

### Backend (`docker/backend.Dockerfile`)

1. **`deps` stage (`node:22.19.0-alpine`):** Copies all workspace `package.json` manifests + `package-lock.json` and runs `npm ci` for `@twiggy/shared` and `@twiggy/server`.
2. **`builder` stage:** Compiles `@twiggy/shared` first, then `@twiggy/server` (`apps/server/dist/index.js`).
3. **`prod-deps` stage:** Runs `npm ci --omit=dev` so dev tools (TypeScript, Vitest, ESLint, `pino-pretty`, Supabase CLI, React) are excluded from the final image.
4. **`runtime` stage (`node:22.19.0-alpine`):** Copies only production `node_modules`, `packages/shared/dist`, and `apps/server/dist`, sets `NODE_ENV=production`, `HOST=0.0.0.0`, `PORT=4000`, switches to non-root user `node`, defines a `/health` `HEALTHCHECK`, and starts Node directly (`CMD ["node", "apps/server/dist/index.js"]`) so `SIGTERM` triggers graceful shutdown.

### Frontend (`docker/frontend.Dockerfile` + `docker/nginx.conf`)

1. **`builder` stage (`node:22.19.0-alpine`):** Installs `@twiggy/shared` and `@twiggy/web` via `npm ci`, injects **only public** `VITE_*` build args, builds `@twiggy/shared`, and runs `vite build` → `apps/web/dist`.
2. **`runtime` stage (`nginxinc/nginx-unprivileged:1.27-alpine`):** Runs Nginx as non-root user (UID `101`) on port `8080`, serves static assets with gzip and security headers, provides `/healthz`, and uses `try_files $uri $uri/ /index.html;` so React Router routes (`/genie`, `/orders/123`, `/developers`) never return 404.

## Ports & Browser Networking

| Service             | Host Port | Container Port | Notes                                                          |
| ------------------- | --------- | -------------- | -------------------------------------------------------------- |
| Frontend (`nginx`)  | `5173`    | `8080`         | Unprivileged non-root Nginx mapped to the familiar port `5173` |
| Backend (`express`) | `4000`    | `4000`         | Explicitly bound to `0.0.0.0` inside the container             |

**Important:** Your React app runs inside your _browser_, not inside the Docker network. Therefore `VITE_API_BASE_URL` must be a browser-accessible URL (`http://localhost:4000`), **never** an internal Docker service name like `http://backend:4000`.

## Build-Time vs Runtime Environment Variables

- **Frontend (build-time):** Vite replaces `import.meta.env.VITE_*` with literal strings during `vite build`. Only public values (`VITE_API_BASE_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`) are allowed as Docker `ARG`s. Changing them requires rebuilding the frontend image.
- **Backend (runtime):** Node.js reads `process.env` when the container starts. Secrets (`SUPABASE_SECRET_KEY`, `GEMINI_API_KEY`) are injected at runtime via `compose.yaml` (`env_file: apps/server/.env`, `required: false`) or platform secrets — **never** baked into image layers or copied by `.dockerignore`.

## Development Workflows

### 1. Native Local Development (Default — No Docker Needed)

```powershell
npm run dev          # Starts Express (4000) and Vite (5173) against Supabase Cloud
```

### 2. Containerized Workflow (Only on Machines With Docker Installed)

```bash
npm run docker:config   # Validate compose.yaml
npm run docker:build    # Build backend & frontend images
npm run docker:up       # Build & start containers in background
npm run docker:logs     # Follow container logs
npm run docker:down     # Stop & remove containers
```

### Cloud Supabase vs Isolated CI Supabase

- **Application database:** Supabase Cloud (no extra Postgres container in `compose.yaml`).
- **Database CI (`.github/workflows/database.yml`):** Starts an isolated ephemeral Supabase Docker stack on GitHub-hosted runners, applies migrations, tests idempotent seeding, and executes all 31 pgTAP assertions.
- **Docker CI (`.github/workflows/docker.yml`):** Validates Compose, builds both images, checks non-root UIDs and absence of `.env`/secrets, boots containers in shell mode, tests `/health`, `/ready` (expected HTTP `503`), `/api/v1/status`, CORS, and SPA route fallback, then cleans up.

## Interpreting `/health` vs `/ready`

- **`GET /health` → HTTP `200`:** Backend process is alive and accepting HTTP traffic.
- **`GET /ready` → HTTP `503` in shell mode:** Expected when Gemini (or Supabase in isolated Docker CI) is unconfigured. Check `data.dependencies.{supabase,database,gemini}.status` to see the exact state of each dependency.

## Triggering Docker Validation Manually on GitHub

1. Open `https://github.com/MOUNIKA061/Twiggy-Genie` → **Actions**.
2. Select **Docker Validation** in the left sidebar.
3. Click **Run workflow** → branch **`main`** → **Run workflow**.

## Troubleshooting Failed Container Builds

- **`npm ci` lockfile mismatch:** Ensure all workspace `package.json` files are copied in the Dockerfile before `npm ci`.
- **Cannot find `@twiggy/shared`:** Confirm `packages/shared` builds before `@twiggy/server` / `@twiggy/web` and both `package.json` and `dist/` are copied into the runtime stage.
- **SPA route returns 404:** Confirm `docker/nginx.conf` includes `try_files $uri $uri/ /index.html;` and is mounted at `/etc/nginx/conf.d/default.conf`.
- **CORS blocked in browser:** Verify `FRONTEND_URL` on the backend matches the exact origin in your browser address bar (`http://localhost:5173`).
