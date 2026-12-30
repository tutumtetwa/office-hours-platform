// The demo logins in the README are public, so anyone can sign in with them. They can use the app, but they
// can't lock other visitors out (password, profile, account deletion), and nothing is emailed to them,
// because the addresses are made up and we don't own the domain.
const DEMO_EMAILS = new Set(['prof.smith@university.edu', 'prof.johnson@university.edu', 'student@university.edu']);
const DEMO_ERROR = "This is a shared demo account, so its settings can't be changed. Register your own account to try this.";

const isDemo = (email) => DEMO_EMAILS.has(String(email || '').toLowerCase());

// What a shared demo login sees instead of another person's real address
const maskEmail = (email) => {
  const [local, domain] = String(email || '').split('@');
  return domain ? `${local.charAt(0)}***@${domain}` : '';
};

module.exports = { isDemo, maskEmail, DEMO_ERROR };
