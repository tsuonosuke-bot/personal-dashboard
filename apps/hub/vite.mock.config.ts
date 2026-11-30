// `npm run dev:mock`: 本番の vite.config.ts に、/api/* を手元で返すモック（dev/mockApi.ts）を足して開発サーバーを立てる。
// 遅延と失敗は MOCK_DELAY="local:150,finance:3000"・MOCK_FAIL="finance" か、起動後の POST /api/__mock で変える。
import { defineConfig, mergeConfig } from "vite";
import baseConfig from "./vite.config.ts";
import { createMockApi, parseDelay, parseFail } from "./dev/mockApi.ts";

export default mergeConfig(
  baseConfig,
  defineConfig({
    server: { host: "127.0.0.1", port: 4190, strictPort: true },
    plugins: [
      {
        name: "hub-mock-api",
        configureServer(server) {
          server.middlewares.use(
            createMockApi({
              delay: parseDelay(process.env.MOCK_DELAY),
              fail: parseFail(process.env.MOCK_FAIL),
            }),
          );
        },
      },
    ],
  }),
);
