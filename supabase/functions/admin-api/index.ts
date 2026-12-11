import { handleAdmin } from "./handler.ts";
import { getUserId, rpc } from "../_shared/runtime.ts";
// deno-lint-ignore no-explicit-any
(globalThis as any).Deno.serve((req: Request) => handleAdmin(req, { rpc, getUserId }));
