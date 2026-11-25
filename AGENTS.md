# AGENTS.md

Guidelines and architectural standards for agents and contributors working on this repository.

## Repository Structure

```text
.
├── AGENTS.md
├── frontend/   # React + TypeScript (Vite) application
└── backend/    # Backend service(s)
```

## Architecture: Hexagonal Architecture (Ports & Adapters) + DDD

All business logic across `backend/` and `frontend/` must follow **Hexagonal Architecture** combined with **Domain-Driven Design (DDD)**.

### Dependency Rule

Dependencies must always point **inward**:

```text
infrastructure (adapters) ──▶ application (use cases) ──▶ domain (core model)
```

- `domain/` must have **zero dependencies** on frameworks, UI libraries, HTTP clients, ORMs, or database drivers.
- `application/` depends only on `domain/` and defines or consumes **ports** (interfaces).
- `infrastructure/` implements outbound ports and exposes inbound adapters (HTTP controllers, persistence repositories, external API clients, React UI components/hooks).

### Core Layers & Responsibilities

Organize features by **Bounded Context / Module** (e.g., `modules/<context>/` or `src/<context>/`), each structured into:

1. **`domain/`**
   - **Entities & Aggregates**: Encapsulate state and enforce domain invariants.
   - **Value Objects**: Immutable, self-validating domain primitives.
   - **Domain Services**: Stateless domain logic spanning multiple entities/aggregates.
   - **Domain Events**: Immutable facts representing state transitions in the domain.
   - **Ports (Outbound Interfaces)**: Repository and external gateway contracts defined in domain terms.
2. **`application/`**
   - **Use Cases / Application Services**: Orchestrate domain objects and ports to fulfill a single business action (Command or Query).
   - **DTOs / Input & Output Contracts**: Explicit request/response shapes decoupling the domain from delivery mechanisms.
3. **`infrastructure/`**
   - **Driving (Primary) Adapters**: REST/GraphQL controllers, CLI handlers, React pages/components, state adapters.
   - **Driven (Secondary) Adapters**: Database repository implementations, HTTP/API clients, message brokers, local storage, mappers.

### DDD & Modeling Rules

- Use **Ubiquitous Language** consistently across filenames, types, methods, and commit messages.
- Validate invariants inside Value Objects and Aggregate roots—never rely solely on UI or controller validation.
- Map external payloads (API JSON, DB rows, form state) to domain objects at the infrastructure boundary via explicit mappers.
- Prefer dependency injection (constructor or factory injection) to bind infrastructure adapters to domain/application ports.

## Git Commit Convention

All commits must be **detailed yet compact**, written strictly in **technical English**.

### Format

Follow Conventional Commits with high information density and zero fluff:

```text
<type>(<scope>): <imperative technical summary (<= 72 chars)>

- <concise bullet describing architectural/domain change or invariant>
- <concise bullet describing key adapters, contracts, or verification>
```

- **Types**: `feat`, `fix`, `refactor`, `arch`, `test`, `docs`, `chore`, `build`, `perf`.
- **Scope**: Bounded context, layer, or workspace area (e.g., `frontend`, `backend`, `auth`, `domain`, `infra`).
- **Subject**: Imperative mood, lowercase after colon, no trailing period, technically precise.
- **Body** (required for non-trivial changes): 1–4 short, information-dense bullets summarizing *what* changed structurally and *why*, avoiding verbose prose.

### Examples

Good:
```text
feat(orders): add CreateOrder use case and repository port

- Define Order aggregate and OrderId/Money value objects enforcing non-negative totals
- Introduce OrderRepository outbound port in domain layer
- Implement CreateOrderCommand handler with domain event emission
```

```text
refactor(frontend): decouple auth API client via AuthGateway port

- Extract AuthGateway interface into application layer
- Move fetch implementation and DTO mapping into infrastructure/http
```

Bad:
```text
update files
```
```text
cambios en el frontend y cosas del login
```

## Development Workflow

### Frontend (`frontend/`)

```bash
cd frontend
npm install
npm run dev      # Start local dev server
npm run build    # Type-check and build production bundle
npm run lint     # Run linter
```

### Verification Expectations

- Keep changes minimal, cohesive, and strictly aligned with layer boundaries.
- Run type-checking, linting, and tests for any modified workspace before finalizing work.
