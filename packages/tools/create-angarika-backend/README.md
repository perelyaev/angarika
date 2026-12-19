# create-angarika

Create an Angarika project with a single command: `package.json`, two
`tsconfig` files, `angarika.config.ts`, `src/app.ts`, `src/server.ts`,
`src/app.test.ts`, README, and AGENTS.md.

## Usage

```bash
npm create angarika@latest my-app
cd my-app
npm i
npm run dev
```

The template is already wired to `@angarika/core`, `@angarika/node`, and
`@angarika/cli`: `src/app.ts` exports the app without side effects,
`src/server.ts` runs it, `npm run build` emits `dist/`, and
`npm run doctor` checks the project. After `npx angarika add pwa`,
`npm run deploy-check` runs doctor plus the PWA smoke test.

Docs: https://angarika.ru

MIT © Angarika contributors
