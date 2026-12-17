/**
 * 404 handler for any unmatched route.
 * Mounted after all routers, before the error handler.
 */
function notFound(req, res) {
  res.status(404).json({
    success: false,
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
}

module.exports = notFound;
