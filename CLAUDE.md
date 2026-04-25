# Admin Self-Serve App

Turborepo monorepo — React 18 + TypeScript + Vite micro frontends.

## Key commands

| Command | Purpose |
|---------|---------|
| `npm run generate` | Regenerate GraphQL types from schema |
| `npm run dev:<app>` | Start a single app (e.g. `npm run dev:copilots`) |
| `npm run lint:fix` | Auto-fix linting issues |
| `npm run test` | Run unit/integration tests |
| `npm run build:affected` | Build only changed workspaces |
| `npm run changeset` | Create a changeset (required before every PR) |

## Git & commits

- Always commit `package.json` and `package-lock.json` when they are modified — these files are part of the work and affect the entire monorepo. Never leave them as uncommitted changes when creating a PR.

## Coding rules

### General
- Code and comments in English
- Add comments only when they clarify non-obvious behavior
- DO NOT remove existing comments unless incorrect or the code they describe was removed

### TypeScript
- No `export default` — use named exports
- Always use arrow functions
- Strict typing — no `any`
- Avoid `as` type assertions; prefer narrowing, generics, or `satisfies` (`as const` is fine)
- Prefer pure data transforms (`map`/`filter`/`reduce`/`flatMap`) over mutating state; use loops only when clearer or necessary

### React
- Functional components with TypeScript
- Avoid `useMemo` and `useCallback` unless there's a measured cost or unstable hook dependency

### Translations
- Translation keys are typed via `@iadvize/admin-translations-types` (external package — do not modify)
- New keys can be freely added in `useXXXTranslations.ts` files — TypeScript errors on new keys are expected and acceptable
- **Never work around type errors** on translation keys (e.g. do not create local module augmentations or cast types)
- When adding new translation keys, always warn the user to add them in **WebTranslateIt**

### Design system
- Use `@iadvize/*` packages — never one-off styling
- When working on UI components, always use the `ori-storybook-mcp` MCP tools to access Storybook's component and documentation knowledge before answering or taking any action
- **CRITICAL: Never hallucinate component properties!** Before using ANY property on a component, you MUST use the MCP tools to check if the property is actually documented
- Query `list-all-documentation` to get a list of all components
- Query `get-documentation` for that component to see all available properties and examples
- Only use properties that are explicitly documented or shown in example stories
- If a property isn't documented, do not assume based on naming conventions — check back with the user
