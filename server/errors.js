class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

function formatError(code, message, details) {
  const error = { code, message };
  if (details !== undefined) {
    error.details = details;
  }
  return { error };
}

// Helper for returning expected business failures inside transactions without throwing/rolling back.
function errorResult(status, code, message, details) {
  return {
    status,
    body: formatError(code, message, details),
  };
}

module.exports = {
  AppError,
  formatError,
  errorResult,
};
