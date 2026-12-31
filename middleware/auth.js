const db = require('../db');

function refuse(req, res) {
  if (req.xhr || req.headers.accept?.includes('application/json')) {
    return res.status(401).json({ error: 'Not authenticated' });
  }
  res.redirect('/login');
}

/* A session says who signed in, not whether they still may. The account is
   looked up each time so that disabling an agent, or changing their role,
   takes effect on their next request rather than when the session runs out. */
async function requireAuth(req, res, next) {
  if (!req.session || !req.session.agentId) return refuse(req, res);
  let agent;
  try {
    const { rows } = await db.query('SELECT role, active FROM agents WHERE id = $1', [req.session.agentId]);
    agent = rows[0];
  } catch (e) {
    console.error('account check:', e.message);
    return res.status(503).json({ error: 'Could not check your account. Please try again.' });
  }
  if (!agent || !agent.active) return req.session.destroy(() => refuse(req, res));
  if (req.session.role !== agent.role) req.session.role = agent.role;
  next();
}

function requireAdmin(req, res, next) {
  if (req.session && req.session.role === 'admin') return next();
  if (req.xhr || req.headers.accept?.includes('application/json')) {
    return res.status(403).json({ error: 'Admin access required' });
  }
  res.redirect('/');
}

module.exports = { requireAuth, requireAdmin };
