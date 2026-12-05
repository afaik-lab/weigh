# weigh.sh

The Weigh website, built with [Astro](https://astro.build) and [Starlight](https://starlight.astro.build).

```bash
bun install
bun run dev      # http://localhost:4321
bun run check    # typechecks the site
bun run build    # static site in dist/
```

## Deploy

Cloudflare Workers Builds deploys the site from this directory, as static assets only
(`wrangler.jsonc`). A push to `main` builds and deploys weigh.sh; any other branch gets a
preview URL. Both only build when the push changes `site/` or `docs/`, because the site
publishes the repository's `docs/` folder. That filter is the build watch paths setting in
the Cloudflare dashboard, on both the production and the preview build, not in this repo.
To serve the build locally the way Cloudflare will:

```bash
bun run build && bunx wrangler dev   # http://localhost:8787
```
