# AGENTS.md — konnectere-admin-bff

Repositorio del ecosistema **Konnectere** (plataforma de micro frontends). Este archivo es el punto de entrada
para cualquier agente de código. Las reglas detalladas viven en `.agents/`.

## Antes de tocar código

1. Leer `.agents/rules/*.md` (arquitectura, stack, convenciones, calidad, versionado, seguridad).
2. Si el cambio es de diseño, crear una propuesta en `openspec/changes/` (skill `openspec-propose`).
3. Trabajar en una rama `feature/*` o `bugfix/*` desde `develop`.

## Reglas no negociables

- TypeScript estricto, ESM, nunca `any` (usar `unknown` + narrowing).
- pnpm únicamente. Node >= 24.
- Identificadores en inglés; documentación y textos de UI en español.
- Sin secretos, hosts ni credenciales reales en el repositorio.
- Conventional Commits, sin trailers de coautoría.
- Definition of Done: lint, typecheck, test y build en verde.

## Mapa de `.agents/`

| Carpeta     | Contenido                                                                  |
| ----------- | -------------------------------------------------------------------------- |
| `rules/`    | Reglas permanentes del repo                                                |
| `agents/`   | Roles especializados (code-reviewer, test-writer, refactor-safe, explorer) |
| `commands/` | Flujos reutilizables (branch, commit, check)                               |
| `skills/`   | Procedimientos OpenSpec (propose, apply, archive)                          |

Fuente canónica de reglas del ecosistema: `konnectere-platform/docs/agents/RULES.md`.
