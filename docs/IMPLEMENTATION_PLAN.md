# Adwa Cyber — Implementation Plan for Suggested Fixes

> Categorized by project phase: **MVP** (must-have before pilot go-live), **Post-MVP** (before production HA), **Scaling** (triggered by real signals per `docs/ARCHITECTURE.md` §6).

---

## Phase Legend

| Phase | When | Gate |
|-------|------|------|
| **MVP** | Before pilot go-live (current milestone) | Regulator demo, pilot org onboarding |
| **Post-MVP** | Before production HA / NBE integration | Horizontal scaling, OpenAPI contract |
| **Scaling** | When ARCHITECTURE.md signals fire | SQLite contention, scan queue backlog, evidence volume |

---

## 1. MVP — Critical Fixes (Before Pilot Go-Live)

These **must** be done before any regulator demo or pilot organization onboarding. Blockers for credibility.

| # | Fix | File(s) | Effort | Risk if Deferred |
|---|-----|---------|--------|------------------|
| **M1** | **Remove `ignoreBuildErrors: true`** — fix type errors | `next.config.ts:33` | 2–4 hrs | Regulator/auditor sees "type errors ignored" — credibility hit |
| **M2** | **MFA backup code rate limiting** — add `failedBackupAttempts` + `lockedUntil` on `User` model | `prisma/schema.prisma`, `src/lib/auth/totp.ts`, `src/app/api/auth/mfa/verify/route.ts` | 3–4 hrs | 8 backup codes brute-forceable; banking regulator will catch this |
| **M3** | **Evidence upload: ClamAV scan** — integrate `clamscan` in container, quarantine on detection, log in `AuthEvent` | `docker-compose.yml`, `Dockerfile`, `src/app/api/evidence/upload/route.ts`, `src/lib/auth/audit.ts` | 4–6 hrs | Malware in evidence vault = regulatory finding; no AV = gap in NBE SBB/83 Art. 12 |
| **M4** | **DAST request deduplication** — shared fetch cache per scan run, respect `Retry-After` | `src/lib/vapt/vapt-engine.ts` (`runDastScan`) | 2–3 hrs | DAST could hammer target; tender §DAST requires throttling + safety |

**MVP Total: ~12–17 hours**

---

## 2. Post-MVP — Production HA & NBE Integration (Before Horizontal Scaling)

These unblock **multi-instance deployment** and **NBE API integration**. Do before `docker compose up` with `replicas > 1`.

| # | Fix | File(s) | Effort | Trigger |
|---|-----|---------|--------|---------|
| **P1** | **Redis rate limiter** — replace in-memory `Map` with `ioredis` sliding window; keep JWT stateless | `src/lib/auth/rate-limit.ts`, `docker-compose.yml` (add Redis), `package.json` | 4–6 hrs | Second app instance / HA (ARCHITECTURE.md signal) |
| **P2** | **OpenAPI 3.1 spec generation** — `@anatine/zod-openapi` or `zod-to-openapi` from route handlers; start with auth + scans + findings + evidence | New: `scripts/generate-openapi.ts`, `src/lib/api-schema.ts` | 6–8 hrs | NBE integration requires documented contract |
| **P3** | **Prisma migration strategy** — `prisma migrate deploy` in CI/CD; `schema.postgres.prisma` as source of truth; remove `db:push --skip-generate` from prod | `.github/workflows/ci.yml`, `scripts/prod-smoke.py`, `docker-entrypoint.sh` | 3–4 hrs | PostgreSQL drift risk in production |
| **P4** | **Session cookie `Secure` + `SameSite=Lax` audit** — verify all auth cookies set correctly in prod behind Caddy | `src/lib/auth/session.ts`, `Caddyfile`, `deploy/Caddyfile` | 1–2 hrs | Plain HTTP = cookies not sent = 401 loops |

**Post-MVP Total: ~14–20 hours**

---

## 3. Scaling — Triggered by Real Signals (Per ARCHITECTURE.md §6)

**Do NOT pre-build these.** Each has a concrete signal in `docs/ARCHITECTURE.md`. Build when the signal fires.

| Signal (from ARCHITECTURE.md) | Move | Files to Create/Modify | Est. Effort |
|-------------------------------|------|------------------------|-------------|
| **SQLite write contention** (>50k evidence rows or multi-GB DB) | Switch to PostgreSQL | Change `DATABASE_URL` + provider in `prisma/schema.prisma`; `prisma migrate deploy` | 2–3 days |
| **Feed-sync volume / freshness demands** | Cron-driven worker calling same engine functions | `scripts/sync-worker.ts`, `docker-compose.yml` (add worker service), reuse `src/lib/soc/intel-feeds.ts` + `src/lib/ethio/ethiocert-feed.ts` | 3–5 days |
| **Long scans blocking requests** | Separate scan worker + `ScanJob` queue | `src/lib/vapt/scan-worker.ts`, `prisma/schema.prisma` (add `ScanJob`), `src/app/api/vapt/scans/route.ts` (enqueue) | 1–2 weeks |
| **Evidence volume** | S3-compatible behind `DATA_DIR` interface | `src/lib/evidence-storage.ts` (S3 adapter), `docker-compose.yml` (MinIO/localstack), keep checksum anchoring | 1 week |
| **Multi-region / national scale** | Split monolith along §3 seams (`soc/` + `ethio/` first) | New repo per domain; shared `src/lib/auth`, `src/lib/db`, `feed-kernel`; API gateway | 4–6 weeks |

**Deliberately NOT planned:** Kubernetes, service mesh, event streaming. (ARCHITECTURE.md §6: "A national-scale Ethiopian deployment has stronger constraints on auditable simplicity than on elastic scale.")

---

## 4. Quick Wins (Low Effort, High Value — Can Parallelize)

| # | Fix | Effort | Phase |
|---|-----|--------|-------|
| Q1 | Add `failedBackupAttempts` + `lockedUntil` to `User` model (part of M2) | 30 min | MVP |
| Q2 | Rate limit on backup code verification endpoint | 1 hr | MVP |
| Q3 | `clamscan` integration in Dockerfile (part of M3) | 2 hrs | MVP |
| Q4 | Shared fetch cache in DAST (part of M4) | 1 hr | MVP |
| Q5 | Remove `typescript.ignoreBuildErrors` (part of M1) | 1 hr | MVP |
| Q6 | Generate OpenAPI spec script (part of P2) | 4 hrs | Post-MVP |
| Q7 | Redis session store for rate limiter (part of P1) | 2 hrs | Post-MVP |

---

## 5. Dependencies & Ordering

```mermaid
graph TD
    M1[M1: Fix TS errors] --> M2[M2: MFA backup rate limit]
    M1 --> M3[M3: ClamAV on upload]
    M1 --> M4[M4: DAST dedup]
    M2 --> P1[P1: Redis rate limiter]
    P1 --> P2[P2: OpenAPI spec]
    P3[P3: Prisma migrate] -.-> P2
    P4[P4: Cookie audit] -.-> P1
    
    S1[Scaling: PostgreSQL] -.->|Signal: SQLite contention| P3
    S2[Scaling: Sync worker] -.->|Signal: Feed volume| P2
    S3[Scaling: Scan worker] -.->|Signal: Scan queue| M4
    S4[Scaling: S3 evidence] -.->|Signal: Evidence volume| M3
```

**Key insight:** MVP fixes (M1–M4) are **independent** and can run in parallel. Post-MVP (P1–P4) depends on M1 (clean types). Scaling items are **trigger-gated** — do not start until the ARCHITECTURE.md signal fires.

---

## 6. Resource Allocation Suggestion

| Sprint | Focus | Deliverable |
|--------|-------|-------------|
| **Sprint 1** | MVP fixes (M1–M4) | All 4 MVP items done; pilot go-live unblocked |
| **Sprint 2** | Post-MVP (P1, P3) | Redis rate limiter + Prisma migrate in CI |
| **Sprint 3** | Post-MVP (P2, P4) | OpenAPI spec + cookie audit |
| **Sprint 4+** | Quick wins + tech debt | Q1–Q7, i18n extraction, service layer extraction |

---

## 7. Definition of Done per Phase

### MVP ✅
- [ ] `next.config.ts` has `ignoreBuildErrors: false` and `bun run build` passes
- [ ] MFA backup codes: 5 failed attempts → 15-min lockout; audit event logged
- [ ] Evidence upload: `clamscan` runs; infected files quarantined; `AuthEvent` type `MALWARE_DETECTED`
- [ ] DAST: single `fetch` per target per scan run; `Retry-After` respected; throttle 150ms maintained

### Post-MVP ✅
- [ ] `docker compose up --scale app=3` works; rate limiter shared via Redis
- [ ] `GET /api/openapi.json` returns valid OpenAPI 3.1 spec for auth/scans/findings/evidence
- [ ] CI/CD runs `prisma migrate deploy`; `db:push` removed from prod scripts
- [ ] Behind Caddy TLS: all auth cookies `Secure; SameSite=Lax`; no 401 cookie loops

### Scaling ✅ (Per Signal)
- [ ] **PostgreSQL:** `DATABASE_URL` points to PG; `prisma migrate deploy` passes; zero downtime
- [ ] **Sync worker:** `bun scripts/sync-worker.ts` runs hourly; `SyncRun` records created; app API unchanged
- [ ] **Scan worker:** `POST /api/vapt/scans` returns `202 Accepted` + `jobId`; worker processes queue; `VaptScan` updated
- [ ] **S3 evidence:** `DATA_DIR=s3://bucket` works; SHA-256 verification unchanged; local dev still uses filesystem

---

## 8. Non-Goals (Explicitly Deferred)

| Item | Reason |
|------|--------|
| Kubernetes / Helm charts | ARCHITECTURE.md: "Deliberately not planned" |
| Service mesh (Istio/Linkerd) | Auditable simplicity > elastic scale |
| Event streaming (Kafka/NATS) | Sync runs + scan jobs are cron-driven; no event bus needed yet |
| GraphQL / tRPC | REST + OpenAPI sufficient for NBE integration |
| Micro-frontends | Single SPA shell; module federation adds complexity without pilot signal |

---

## 9. Tracking

This plan lives in `docs/IMPLEMENTATION_PLAN.md`. Update checkboxes as items complete. Link PRs to each item.

> **Reference:** `docs/ARCHITECTURE.md` §6 (Scaling evolution), §7 (Refactoring roadmap), `docs/DECISIONS.md` (decision log D1–D6).