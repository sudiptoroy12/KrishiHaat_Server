/**
 * Consistent success responses. Errors are handled centrally by
 * middlewares/errorHandler.js as { success: false, message }.
 * Success shape: { success: true, ...data }.
 */
export function ok(res, data = {}) {
  return res.json({ success: true, ...data });
}

export function created(res, data = {}) {
  return res.status(201).json({ success: true, ...data });
}
