import 'dotenv/config';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';

import { cleanAndRepairData } from './src/services/dataCleaner';
import { db, firestoreQuery, firestoreAdd, firestoreUpdate, firestoreDelete } from './src/services/firebaseService';
import { isGeminiAvailable } from './src/utils/gemini';
import { cacheGet, cacheSet, cache } from './src/services/cacheService';
import admin from 'firebase-admin';
import careerRoutes from './src/routes/careerRoutes';
import interviewRoutes from './src/routes/interviewRoutes';
import testRoutes from './src/routes/testRoutes';
import jobRoutes from './src/routes/jobRoutes';

// Run Data Cleaning once all imports are loaded
cleanAndRepairData();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Fallbacks for community
const FALLBACK_EVENTS = [
  { id: '1', title: 'CodeStorm 2026', subtitle: 'National Level Hackathon', date: '20 - 22 Apr 2026', location: 'Online', icon: '💻' },
  { id: '2', title: 'AI Workshop', subtitle: 'By Google Developer Group', date: '25 Apr 2026', location: 'Auditorium', icon: '🤖' },
  { id: '3', title: 'Tech Talk', subtitle: 'Career in Data Science', date: '30 Apr 2026', location: 'Seminar Hall', icon: '📊' },
];

const FALLBACK_CLUBS = [
  { id: '1', name: 'Coding Club', members: '1200 Members', description: 'Building. Learning. Growing.', icon: '💻' },
  { id: '2', name: 'Robotics Club', members: '850 Members', description: 'Innovate. Build. Automate.', icon: '⚙️' },
  { id: '3', name: 'AI Club', members: '950 Members', description: 'Explore. Learn. Implement.', icon: '🧠' },
];

const FALLBACK_POSTS = [
  { id: 'fp-1', authorName: 'Rahul Sharma', authorAvatar: 'https://i.pravatar.cc/150?u=rahul', time: '2h ago', content: 'Just cleared TCS Digital! The AI mock interviews here really helped. 🙌', likesCount: 24, comments: 5 },
  { id: 'fp-2', authorName: 'Priya Patel', authorAvatar: 'https://i.pravatar.cc/150?u=priya', time: '5h ago', content: 'Looking for teammates for Smart India Hackathon. Need React + Node.js devs!', likesCount: 15, comments: 8 },
];

async function seedDatabaseIfEmpty() {
    if (!db) return;
    try {
        const [e, c, p] = await Promise.all([
            firestoreQuery('events'), firestoreQuery('clubs'), firestoreQuery('community_posts')
        ]);
        if (e.length === 0) for (const item of FALLBACK_EVENTS) await firestoreAdd('events', item);
        if (c.length === 0) for (const item of FALLBACK_CLUBS) await firestoreAdd('clubs', item);
        if (p.length === 0) for (const item of FALLBACK_POSTS) await firestoreAdd('community_posts', item);
        console.log("🌱 Database seeding check complete.");
    } catch (err) { console.error("Failed to seed database", err); }
}

async function startServer() {
  const app = express();
  const PORT = 5000;
  app.use(express.json());

  // Seed on boot if possible
  seedDatabaseIfEmpty();

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      gemini: isGeminiAvailable(),
      firebase: !!db,
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api/career', careerRoutes);
  app.use('/api/interview', interviewRoutes);
  app.use('/api/test', testRoutes);
  app.use('/api/jobs', jobRoutes);
  
  app.get('/api/opportunities', async (req, res) => {
    try {
        const type = req.query.type as string;
        const { getLocalFallbackJobs } = await import('./src/services/jobService');
        res.json(getLocalFallbackJobs(type || 'All'));
    } catch {
        res.json([]);
    }
  });

  // ── Leaderboard ─────────────────────────────────────────────────────────────
  app.get('/api/leaderboard', async (req, res) => {
    try {
        const users = await firestoreQuery('users');
        const sorted = users
            .filter(u => u.role === 'student' || !u.role)
            .map(u => {
                const c = parseFloat(u.cgpa || "0");
                const a = parseFloat(u.attendance_percentage || "0");
                let category = "Not Eligible";
                if (c >= 8.5 && a >= 75) category = "Category 1";
                else if (c >= 7.5 && a >= 60) category = "Category 2";
                else if (c >= 7.0 && a >= 60) category = "Category 3";
                
                const finalScore = c * 10 + (a / 10);
                return { ...u, category, finalScore };
            })
            .sort((a, b) => (b.finalScore || 0) - (a.finalScore || 0));
        res.json(sorted);
    } catch { res.json([]); }
  });

  // ── Profile ──────────────────────────────────────────────────────────────────
  app.put('/api/profile/:uid', async (req, res) => {
    try {
        const ok = await firestoreSet('users', req.params.uid, req.body);
        if (ok) res.json({ success: true, ...req.body });
        else res.status(500).json({ error: 'Failed' });
    } catch (e: any) { res.status(500).json({ error: e.message }); }
  });

  // ── Attendance ───────────────────────────────────────────────────────────────
  app.get('/api/attendance', async (req, res) => {
    const { studentId } = req.query;
    const filters: any[] = studentId ? [['studentId', '==', studentId]] : [];
    const logs = await firestoreQuery('attendance', filters);
    res.json(logs);
  });

  app.post('/api/attendance', async (req, res) => {
    const id = await firestoreAdd('attendance', { ...req.body, timestamp: new Date().toISOString() });
    if (id) res.json({ id, ...req.body });
    else res.status(500).json({ error: 'Failed' });
  });

  // ── Club Members ──────────────────────────────────────────────────────────────
  app.get('/api/club-members', async (req, res) => {
    const { clubId } = req.query;
    const filters: any[] = clubId ? [['clubId', '==', clubId]] : [];
    const members = await firestoreQuery('club_members', filters);
    res.json(members);
  });

  app.post('/api/club-members', async (req, res) => {
    const { clubId, userId, userName } = req.body;
    const id = await firestoreAdd('club_members', { clubId, userId, userName, joinedAt: new Date().toISOString() });
    if (id) res.json({ id, ...req.body });
    else res.status(500).json({ error: 'Failed' });
  });

  app.delete('/api/club-members/:id', async (req, res) => {
    const ok = await firestoreDelete('club_members', req.params.id);
    if (ok) res.json({ success: true });
    else res.status(500).json({ error: 'Failed' });
  });

  // Legacy fallback
  app.post('/api/ai', async (req, res) => {
    try {
      const { type, payload } = req.body;
      if (type === 'interview') {
        const { category, company, role, history, forceFinish } = payload;
        const { buildInitialInterviewMessage, getNextQuestionFromBank } = await import('./src/services/interviewService');
        if (!history || history.length === 0) {
          const { reply } = buildInitialInterviewMessage(category, company, role);
          return res.json({ reply, isFinished: false });
        }
        if (forceFinish) {
          // Internal call to feedback logic
          const { history: h } = payload;
          const userAnswers = h.filter((_: any, i: number) => i % 2 === 1).map((m: any) => m.text);
          const score = Math.min(95, 45 + userAnswers.length * 5);
          return res.json({ reply: 'Interview complete.', isFinished: true, feedback: { score, strengths: ['Good'], weaknesses: ['Practice'], suggestedLearning: ['DSA'] } });
        }
        const questionIndex = Math.floor(history.length / 2);
        const nextQ = getNextQuestionFromBank(category, company, role, questionIndex);
        return res.json({ reply: `**Question ${questionIndex + 1}:** ${nextQ}`, isFinished: false });
      }
      if (type === 'test') {
        const { getMCQsFromBank } = await import('./src/services/testService');
        return res.json({ questions: getMCQsFromBank(payload.category, payload.role) });
      }
      if (type === 'career') {
        const { generateLocalCareerGuidance } = await import('./src/services/careerService');
        return res.json(generateLocalCareerGuidance(payload, [], []));
      }
      if (type === 'assistant') {
        const { detectIntentAndAnswer } = await import('./src/services/careerService');
        const { question, context } = payload;
        const local = detectIntentAndAnswer(question, context);
        if (local) return res.json({ answer: local });
        
        if (isGeminiAvailable()) {
           const { callGemini } = await import('./src/utils/gemini');
           try {
             const ans = await callGemini(`Answer as a career guide: ${question}`, false);
             return res.json({ answer: ans });
           } catch { /* fallback */ }
        }
        return res.json({ answer: "I recommend building projects and practicing DSA to improve your profile." });
      }
      if (type === 'job_suggestions') {
        const { getBestRole } = await import('./src/services/careerService');
        const topRole = getBestRole(payload.skills || [], parseFloat(payload.cgpa || "0"));
        return res.json({ suggestions: [topRole] });
      }
      res.status(400).json({ error: `Unknown AI type: ${type}` });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Community & Admin Endpoints
  const adminFieldValue = admin.firestore.FieldValue;

  app.get('/api/events', async (_req, res) => {
    const cached = cacheGet('events');
    if (cached) return res.json(cached);
    const events = await firestoreQuery('events');
    const result = events.length > 0 ? events : FALLBACK_EVENTS;
    cacheSet('events', result, 30 * 60 * 1000);
    res.json(result);
  });
  app.post('/api/events', async (req, res) => {
    const id = await firestoreAdd('events', req.body);
    if (id) { cache.delete('events'); res.json({ id, ...req.body }); } else res.status(500).json({ error: 'Failed' });
  });
  app.put('/api/events/:id', async (req, res) => {
    const ok = await firestoreUpdate('events', req.params.id, req.body);
    if (ok) { cache.delete('events'); res.json({ id: req.params.id, ...req.body }); } else res.status(500).json({ error: 'Failed' });
  });
  app.delete('/api/events/:id', async (req, res) => {
    const ok = await firestoreDelete('events', req.params.id);
    if (ok) { cache.delete('events'); res.json({ success: true }); } else res.status(500).json({ error: 'Failed' });
  });

  app.get('/api/clubs', async (_req, res) => {
    const cached = cacheGet('clubs');
    if (cached) return res.json(cached);
    const clubs = await firestoreQuery('clubs');
    const result = clubs.length > 0 ? clubs : FALLBACK_CLUBS;
    cacheSet('clubs', result, 30 * 60 * 1000);
    res.json(result);
  });
  app.post('/api/clubs', async (req, res) => {
    const id = await firestoreAdd('clubs', req.body);
    if (id) { cache.delete('clubs'); res.json({ id, ...req.body }); } else res.status(500).json({ error: 'Failed' });
  });
  app.put('/api/clubs/:id', async (req, res) => {
    const ok = await firestoreUpdate('clubs', req.params.id, req.body);
    if (ok) { cache.delete('clubs'); res.json({ id: req.params.id, ...req.body }); } else res.status(500).json({ error: 'Failed' });
  });
  app.delete('/api/clubs/:id', async (req, res) => {
    const ok = await firestoreDelete('clubs', req.params.id);
    if (ok) { cache.delete('clubs'); res.json({ success: true }); } else res.status(500).json({ error: 'Failed' });
  });

  app.get('/api/community', async (_req, res) => {
    const cached = cacheGet('community');
    if (cached) return res.json(cached);
    const posts = await firestoreQuery('community_posts');
    const result = posts.length > 0 ? posts : FALLBACK_POSTS;
    cacheSet('community', result, 5 * 60 * 1000);
    res.json(result);
  });
  app.post('/api/community', async (req, res) => {
    const postData = {
        likesCount: 0,
        comments: 0,
        time: 'Just now',
        timestamp: new Date().toISOString(),
        ...req.body
    };
    const id = await firestoreAdd('community_posts', postData);
    if (id) { cache.delete('community'); res.json({ id, ...postData }); } 
    else res.status(500).json({ error: 'Failed' });
  });

  app.post('/api/community/:id/like', async (req, res) => {
    try {
        const ok = await firestoreUpdate('community_posts', req.params.id, { likesCount: adminFieldValue.increment(1) });
        if (ok) { cache.delete('community'); return res.json({ success: true }); }
    } catch {}
    res.json({ success: true, note: 'Action simulated on fallback post' });
  });

  app.post('/api/community/:id/reply', async (req, res) => {
    try {
        const ok = await firestoreUpdate('community_posts', req.params.id, { comments: adminFieldValue.increment(1) });
        if (ok) { cache.delete('community'); return res.json({ success: true }); }
    } catch {}
    res.json({ success: true, note: 'Action simulated on fallback post' });
  });

  app.delete('/api/community/:id', async (req, res) => {
    const ok = await firestoreDelete('community_posts', req.params.id);
    if (ok) { cache.delete('community'); res.json({ success: true }); } 
    else res.status(500).json({ error: 'Failed' });
  });

  app.get('/api/admin/users', async (_req, res) => {
    const users = await firestoreQuery('users');
    res.json(users);
  });
  app.get('/api/admin/stats', async (_req, res) => {
    try {
        const [u, t, i, j, e, c, p] = await Promise.all([
            firestoreQuery('users'),
            firestoreQuery('test_attempts'),
            firestoreQuery('ai_interviews'),
            firestoreQuery('jobs'),
            firestoreQuery('events'),
            firestoreQuery('clubs'),
            firestoreQuery('community_posts')
        ]);
        res.json({
            totalUsers: u.length,
            totalStudents: u.filter(user => user.role === 'student' || !user.role).length,
            totalTeachers: u.filter(user => user.role === 'teacher').length,
            hrAccounts: u.filter(user => user.role === 'hr').length,
            communityPosts: p.length,
            jobPostings: j.length,
            internships: j.filter((job: any) => job.type === 'Internship').length,
            events: e.length,
            totalClubs: c.length
        });
    } catch {
        res.json({ totalUsers: 0, totalStudents: 0, totalTeachers: 0, hrAccounts: 0, communityPosts: 0, jobPostings: 0, internships: 0, events: 0, totalClubs: 0 });
    }
  });

  app.get('/api/admin/analytics', async (_req, res) => {
    const [u, t, i, j] = await Promise.all([
      firestoreQuery('users'), firestoreQuery('test_attempts'), firestoreQuery('ai_interviews'), firestoreQuery('jobs')
    ]);
    res.json({
      totalUsers: u.length, totalTests: t.length, totalInterviews: i.length, totalJobs: j.length,
      recentActivity: [...t, ...i].sort((a: any, b: any) => new Date(b.date || b.timestamp).getTime() - new Date(a.date || a.timestamp).getTime()).slice(0, 10),
    });
  });

  try {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);

    app.use('*', async (req, res, next) => {
      try {
        const url = req.originalUrl;
        if (url.startsWith('/api')) return next();
        let template = readFileSync(path.resolve(__dirname, 'index.html'), 'utf-8');
        template = await vite.transformIndexHtml(url, template);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(template);
      } catch (e: any) {
        vite.ssrFixStacktrace(e);
        next(e);
      }
    });
  } catch (e) {
    console.warn('Vite failed to start:', e);
  }

  app.listen(PORT, () => {
    console.log(`🚀 Production Architecture Running`);
    console.log(`🌐 Server running at http://localhost:${PORT}`);
  });
}

startServer();