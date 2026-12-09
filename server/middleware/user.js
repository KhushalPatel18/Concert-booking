const { AppError } = require('../errors');

const VALID_USERS = new Set(['user1', 'user2', 'user3', 'user4', 'user5']);

function isValidUser(userId) {
  return typeof userId === 'string' && VALID_USERS.has(userId);
}

function requireUser(req, res, next) {
  const userId = req.get('X-User-Id');
  if (!isValidUser(userId)) {
    return next(
      new AppError(400, 'MISSING_USER', 'X-User-Id header must be one of user1..user5')
    );
  }
  req.userId = userId;
  return next();
}

function optionalUser(req, res, next) {
  const userId = req.get('X-User-Id');
  req.userId = isValidUser(userId) ? userId : null;
  return next();
}

module.exports = {
  VALID_USERS,
  isValidUser,
  requireUser,
  optionalUser,
};
