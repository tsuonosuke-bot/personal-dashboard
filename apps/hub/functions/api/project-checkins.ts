import { publicError, type DashboardEnv } from "../_shared/dashboard.ts";
import { listProjectCheckins, readCheckinProjectId } from "../_shared/projectCheckins.ts";

interface FunctionContext {
  request: Request;
  env: DashboardEnv;
}

const headers = { "Cache-Control": "private, no-store", "Content-Type": "application/json; charset=utf-8" };

export const onRequest = async (context: FunctionContext): Promise<Response> => {
  if (context.request.method !== "GET") {
    return new Response("Method Not Allowed\n", { status: 405, headers: { Allow: "GET" } });
  }
  const projectId = readCheckinProjectId(new URL(context.request.url));
  if (!projectId) return Response.json({ error: "Project IDが正しくありません。" }, { status: 400, headers });
  try {
    return Response.json({ checkins: await listProjectCheckins(context.env, projectId) }, { headers });
  } catch (error) {
    const failure = publicError(error);
    console.error(`project checkins failed: ${failure.code}`);
    return Response.json({ error: failure.message }, { status: failure.status, headers });
  }
};
