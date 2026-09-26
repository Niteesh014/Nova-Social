// Shared strong-password rule for anywhere a user sets/changes their
// password (signup, "change password", "set a password" for a
// Google-only account) -- kept in one place so those flows can't drift
// out of sync with each other.
//
// Requires 8+ characters, at least one uppercase letter, one lowercase
// letter, one number, and one special (non-alphanumeric) character.
const STRONG_PASSWORD_RE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;
const WEAK_PASSWORD_MESSAGE = 'password must be at least 8 characters and include an uppercase letter, a lowercase letter, a number, and a special character';

function isStrongPassword(password) {
  return typeof password === 'string' && STRONG_PASSWORD_RE.test(password);
}

module.exports = { STRONG_PASSWORD_RE, WEAK_PASSWORD_MESSAGE, isStrongPassword };
