// Express 4 does not forward rejected promises to the error middleware.
module.exports = function asyncRoute(handler) {
  return (req, res, next) => handler(req, res, next).catch(next);
};
