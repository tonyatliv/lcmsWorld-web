import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  // plugins-local/ holds installed third-party plugin builds (gitignored), not our source
  { ignores: ["dist/**", "src/wasm-pkg/**", "plugins-local/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
);
