/**
 * AI controller - thin: validate the message, call the service, respond
 * { reply }. Quota/availability failures arrive as ApiError and leave
 * through the centralized error handler with a friendly message.
 */
import { ok } from "../../utils/respond.js";
import * as aiService from "./service.js";

/** POST /api/ai/assistant - Harvest Assistant chat. */
export async function assistant(req, res, next) {
  try {
    const { reply } = await aiService.askAssistant(req.body ?? {});
    return ok(res, { reply });
  } catch (err) {
    return next(err);
  }
}
