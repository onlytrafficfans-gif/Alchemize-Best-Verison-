import { handleIapVerify } from "./handler.ts";
import { env, getUserId, rpc } from "../_shared/runtime.ts";
// deno-lint-ignore no-explicit-any
(globalThis as any).Deno.serve((req: Request) => handleIapVerify(req, { rpc, getUserId, env }));
