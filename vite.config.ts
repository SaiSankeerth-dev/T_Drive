import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, "./src/config/");
  const proxyURL = env.VITE_PROXY_URL || "http://127.0.0.1:3000";

  return {
    plugins: [react()],
    build: {
      outDir: "dist-frontend",
    },
    resolve: {
      extensions: [".js", ".jsx", ".ts", ".tsx"],
    },
    envDir: "./src/config/",
    server: {
      proxy: {
        "/api": {
          target: proxyURL,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api/, ""),
        },
      },
      host: true,
    },
  };
});
