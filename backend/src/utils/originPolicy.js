// CORS requests from arbitrary origins must not receive credentialed access.
function originPolicy(allowedOrigin) {
  const trustedOrigin = new URL(allowedOrigin).origin;
  return (origin, callback) => {
    // Non-browser clients and same-origin requests may omit Origin.
    if (!origin || origin === trustedOrigin) {
      return callback(null, true);
    }
    const error = new Error('CORS origin blocked');
    error.status = 403;
    return callback(error);
  };
}
module.exports = { originPolicy };
