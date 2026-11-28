# Req. #18 — Pipeline CI/CD con Vitest y análisis estático (SonarCloud)

Archivo: `.github/workflows/ci.yml`. Se ejecuta en cada *push* y *pull request* hacia `main` (y manualmente).

## Qué hace

| Job | Paso | Bloquea el merge |
| :-- | :-- | :-: |
| `test-and-build` | Instala con `bun install --frozen-lockfile` (con caché) | Sí |
| | **Lint** (`bun run lint`) | Solo con `CI_STRICT=true` |
| | **Tipos** (`bunx tsc --noEmit`) | Solo con `CI_STRICT=true` |
| | **Pruebas unitarias Vitest** (`bun run test`) | Sí |
| | Cobertura Vitest → `coverage/lcov.info` (si `@vitest/coverage-v8` está instalado) | No |
| | Pruebas `node:test`: reporte de disponibilidad y función de correo *on-hold* (antes no se ejecutaban en CI) | Sí |
| | **Build** (`bun run build`) | Sí |
| | **SonarCloud** (si existe `SONAR_TOKEN`) | Solo con `SONAR_WAIT_QG=true` |
| `e2e` (depende del anterior) | Playwright (Chromium) + reporte HTML como artefacto | Sí |

Mejoras respecto al CI previo: `concurrency` (cancela ejecuciones obsoletas), `permissions` mínimos, caché de dependencias,
`timeout-minutes`, lint/tipos/E2E/Sonar, y las pruebas `node:test` que existían pero nadie ejecutaba.

> **Por qué lint y tipos arrancan como informativos:** el código existente no se ha pasado por ESLint/Prettier con la regla `prettier/prettier`
> activa, por lo que hacerlos bloqueantes hoy rompería el pipeline de todo el equipo. Se ven como advertencias en el job; cuando
> estén limpios se activa `CI_STRICT=true` (Settings → Secrets and variables → Actions → *Variables*).

## Activar SonarCloud (una vez)

1. Entra a <https://sonarcloud.io> con GitHub → *Analyze new project* → selecciona `medicita-hub`.
2. Elige **GitHub Actions** como método de análisis (desactiva *Automatic Analysis*).
3. Copia *Organization key* y *Project key* a `sonar-project.properties` (reemplaza los `TODO`).
4. *My Account → Security → Generate token* → guárdalo como secret `SONAR_TOKEN` en GitHub.
5. Abre un PR: el job publicará el análisis y SonarCloud comentará el resultado en el PR.
6. (Opcional) Para que un *Quality Gate* fallido bloquee: variable `SONAR_WAIT_QG=true`.

Sin `SONAR_TOKEN` el paso se omite con una advertencia (los PRs de forks no tienen acceso a secrets).

## Cobertura de pruebas

Vitest ya está configurado (`vite.config.ts → test.coverage`). Para activarla:

```bash
bun add -d @vitest/coverage-v8@^5.1.0   # actualiza bun.lock
npm install --package-lock-only          # actualiza package-lock.json (el repo mantiene ambos)
```

Desde ese commit el CI genera `coverage/lcov.info`, lo sube como artefacto y SonarCloud lo muestra.
Localmente: `bunx vitest run --coverage`.

## Alternativa: Codacy

El requerimiento admite SonarCloud **o** Codacy. Si prefieren Codacy: conectar el repo desde <https://app.codacy.com>
(analiza automáticamente en cada PR sin pasos en el workflow) y, para cobertura, subir `coverage/lcov.info` con
`codacy/codacy-coverage-reporter-action` y el secret `CODACY_PROJECT_TOKEN`. No usar ambos a la vez.
