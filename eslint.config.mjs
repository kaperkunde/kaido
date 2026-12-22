import { nextConfig } from "@kaperkunde/config/eslint"

export default nextConfig({
  extra: [
    {
      // lib/core is the domain layer: framework-free, so tests, the MCP
      // server and the scheduler drive it with an explicit db.
      files: ["lib/core/**/*.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                regex:
                  "^(next|react|react-dom)(/|$)|^@/(lib/actions|lib/server|components|app)(/|$)",
                message:
                  "lib/core must not depend on Next.js or React. Pass what you need in as arguments.",
              },
            ],
          },
        ],
      },
    },
  ],
})
