// Wraps an async Express route handler so a rejected promise (a thrown
// error inside an `async (req, res) => {...}` handler) is forwarded to
// Express's error-handling middleware instead of silently hanging the
// request forever. Express 4 does not do this automatically for async
// handlers — only for handlers that throw synchronously.
function asyncHandler(fn) {
  return function wrapped(req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

module.exports = { asyncHandler };
