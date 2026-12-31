import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    fs: {
      deny: [
        ".env",
        ".env.*",
        "*.{crt,pem}",
        "**/.git/**",
        "navrh_hry.md",
        "supabase/functions/_shared/content.json",
        "**/supabase/functions/_shared/content.json",
        "data/**",
        "**/data/**",
        "supabase/**",
        "**/supabase/**",
        "scripts/**",
      ],
    },
  },
  test: {
    environment: "node",
  },
});
