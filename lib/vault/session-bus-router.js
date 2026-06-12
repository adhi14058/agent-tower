// GET /api/sessions/:id/siblings only (Task 7). Same-feature sessions first, then
// the rest of the project. This plan does NOT build POST status/transcript (Plan 1)
// or naming (Plan 1). Factory so server.js injects the live registry.
const express = require('express');

function sessionBusRouter({ sessions }) {
  const router = express.Router();

  router.get('/api/sessions/:id/siblings', (req, res) => {
    const self = sessions.get(req.params.id);
    if (!self) return res.status(404).json({ error: 'no such session' });
    const brief = (s) => ({ id: s.id, name: s.meta ? s.meta.name : s.label, status: s.status });
    const feature = [];
    const project = [];
    for (const s of sessions.values()) {
      if (s.id === self.id) continue;
      if (s.project !== self.project) continue;
      if (s.feature === self.feature) feature.push(brief(s));
      else project.push(brief(s));
    }
    res.json({ feature, project });
  });

  return router;
}

module.exports = { sessionBusRouter };
