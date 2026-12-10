import { handleAppleNotification } from "./handler.ts";
import { env, rpc } from "../_shared/runtime.ts";
// deno-lint-ignore no-explicit-any
(globalThis as any).Deno.serve((req: Request) => handleAppleNotification(req, { rpc, env }));
