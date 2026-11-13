import { defineConfig } from "vite";

// relative asset paths so dist/ works from any sub-directory (S14 step 1)
export default defineConfig({ base: "./" });
