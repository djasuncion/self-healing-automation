import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: [".claude/", ".next/", "out/", "node_modules/", "next-env.d.ts", ".local/", "test-results/"] },
  ...tseslint.configs.strict,
  { rules: { "@typescript-eslint/no-non-null-assertion": "error" } },
);
