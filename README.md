# Akashic Computer

An open-weight model atlas. It follows the path a reader takes: family, release, size, variant, artifact, then the runtime, benchmark and memory evidence for that artifact.

## Develop

```bash
npm install
npx convex dev   # first run opens the Convex login and project setup
npm run dev      # http://localhost:3000
```

The checks are the scripts in `package.json`; CI runs them in `.github/workflows/verify.yml`.

## Further reading

- `DESIGN.md`: design tokens, kept equal to the stylesheet by a test
- `docs/operations.md`: deployment, webhooks and operator commands
- `docs/zima-controller.md`: the always-on controller
- `docs/v2-plan.md`: the proposed v2 direction
- `local-computer/README.md`: the LAN companion and desktop plugin
