import { handle } from "../../registration/queue.mjs";

export function onRequest({ request, env }) {
  return handle(request, env);
}
