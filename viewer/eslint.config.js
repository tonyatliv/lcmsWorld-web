import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**", "src/wasm-pkg/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
);
