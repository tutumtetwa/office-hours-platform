// HTML-escape anything user-controlled before it goes into an email body.
// Names, topics and cancellation reasons come from users, so without this
// one user could inject links or markup into an email sent to someone else.
const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function h(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[&<>"']/g, (c) => MAP[c]);
}

// Escape every string inside plain objects/arrays (used at the email-template boundary).
function escapeDeep(value) {
  if (typeof value === 'string') return h(value);
  if (Array.isArray(value)) return value.map(escapeDeep);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, escapeDeep(v)]));
  }
  return value;
}

module.exports = { h, escapeDeep };
