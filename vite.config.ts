import { defineConfig } from "vite-plus";

export default defineConfig({
  test: { include: ["packages/*/src/**/*.test.ts", "apps/*/src/**/*.test.ts", "scripts/**/*.test.ts"] },
  fmt: { ignorePatterns: ["pnpm-lock.yaml"] },
  lint: {
    plugins: ["typescript", "react", "import", "unicorn", "oxc"],
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    categories: { correctness: "error", suspicious: "warn" },
    ignorePatterns: ["**/dist", "**/release"],
    options: { typeAware: true, typeCheck: true },
    rules: {
      "react/react-in-jsx-scope": "off",
      "react/exhaustive-deps": "error",
      "import/no-unassigned-import": "off",
      "typescript/no-explicit-any": "error",
      "eslint/no-shadow": "off",
      "unicorn/no-array-sort": "off",
      "unicorn/consistent-function-scoping": "off",
      "eslint/no-underscore-dangle": "off",
      "vite-plus/prefer-vite-plus-imports": "error",
      "vite-plus/vitest-matcher-types": "error",
      // These need types and flag code that is right as it stands: form fields that are always
      // text, parsed JSON given its type, effects that return a cleanup only sometimes.
      "typescript/no-base-to-string": "off",
      "typescript/no-unsafe-type-assertion": "off",
      "typescript/consistent-return": "off",
      "typescript/no-unnecessary-type-assertion": "off",
      "typescript/no-unnecessary-type-arguments": "off",
      "typescript/no-unnecessary-type-parameters": "off",
      "typescript/no-unsafe-class-instance-assignment": "off",
    },
  },
});
