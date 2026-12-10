// Use public DNS for the Atlas lookup (fixes querySrv ECONNREFUSED on some networks)
if (!process.env.VERCEL) {
  const dns = require('node:dns');
  dns.setServers(['8.8.8.8', '1.1.1.1']);
}

require('dotenv').config();

const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');

const app = express();

/* ---------- Middleware ---------- */
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve ONLY the public folder (HTML pages). Backend code and .env are never exposed.
const PUBLIC_DIR = path.join(__dirname, 'public');
app.get('/', (req, res) => res.redirect('/Home.html'));
app.use(express.static(PUBLIC_DIR));

/* ---------- Config checks ---------- */
const MONGO_URI = process.env.MONGO_URI;
const JWT_SECRET = process.env.JWT_SECRET;

if (!MONGO_URI) {
  console.error('❌ MONGO_URI is missing in .env');
  process.exit(1);
}
if (!JWT_SECRET) {
  console.error('❌ JWT_SECRET is missing in .env');
  process.exit(1);
}

/* ---------- MongoDB connection (Serverless-safe) ---------- */
let cachedConn = null;

async function connectDB() {
  if (mongoose.connection.readyState === 1) return;
  if (!cachedConn) {
    cachedConn = mongoose
      .connect(MONGO_URI, { serverSelectionTimeoutMS: 15000 })
      .then((m) => {
        console.log('✅ MongoDB Connected Successfully!');
        return m;
      })
      .catch((err) => {
        cachedConn = null;
        console.error('❌ DB Error:', err.message);
        throw err;
      });
  }
  await cachedConn;
}

// Har /api/ request se pehle DB connection ensure karein
app.use('/api', async (req, res, next) => {
  try {
    await connectDB();
    next();
  } catch (err) {
    res.status(503).json({ message: 'Database se connect nahi ho saka', error: err.message });
  }
});

// Local server start hone par bhi connect karein
connectDB().catch(() => {});

/* ---------- Models ---------- */
const userSchema = new mongoose.Schema(
  {
    fullName: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, required: true }, // bcrypt hash
    role: { type: String, default: 'learner' },
    bio: { type: String, default: '' },        // short introduction
    city: { type: String, default: '' },
    university: { type: String, default: '' },
    linkedin: { type: String, default: '' },   // LinkedIn profile link
    portfolio: { type: String, default: '' },  // projects / personal website
    profileCompleted: { type: Boolean, default: false }, // first-time setup done?
    skillsOffered: { type: [String], default: [] },
    skillsWanted: { type: [String], default: [] },
  },
  { timestamps: true }
);
// Indexes: speed up skill matching (multikey indexes on arrays)
userSchema.index({ skillsOffered: 1 });
userSchema.index({ skillsWanted: 1 });

const User = mongoose.model('User', userSchema);

const swapRequestSchema = new mongoose.Schema(
  {
    from: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    to: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    requestedSkill: { type: String, required: true, trim: true }, // what "from" wants to learn from "to"
    offeredSkill: { type: String, required: true, trim: true },   // what "from" offers in return
    message: { type: String, default: '', trim: true },
    status: {
      type: String,
      enum: ['pending', 'accepted', 'declined', 'cancelled', 'completed'],
      default: 'pending',
    },
    totalSessions: { type: Number, default: 3, min: 1, max: 52 }, // planned weeks (each logged session = 1 week)
    senderRoadmap: { type: String, default: '' },   // Google Doc link: sender's roadmap (sent with the proposal)
    receiverRoadmap: { type: String, default: '' }, // Google Doc link: receiver's roadmap (added when accepting)
    resourceLink: { type: String, default: '' },    // Google Drive folder with videos / notes
    // Phase 2: final quiz (Google Form) + certificates
    senderQuiz: { type: String, default: '' },          // Google Form made by the sender, taken by the receiver
    receiverQuiz: { type: String, default: '' },        // Google Form made by the receiver, taken by the sender
    senderQuizDone: { type: Boolean, default: false },  // sender took the receiver's quiz
    receiverQuizDone: { type: Boolean, default: false },// receiver took the sender's quiz
    completedAt: { type: Date, default: null },
    sessionsDone: { type: Number, default: 0, min: 0 },           // progress
    sessionLink: { type: String, default: '' },                   // Google Meet / Zoom / WhatsApp link
    sessionNote: { type: String, default: '', trim: true },       // e.g. "Saturdays 8pm - share notes on Drive"
  },
  { timestamps: true }
);
swapRequestSchema.index({ to: 1, status: 1 });
swapRequestSchema.index({ from: 1, status: 1 });

const SwapRequest = mongoose.model('SwapRequest', swapRequestSchema);

/* HELPERS START (pure functions, no database) */
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const norm = (s) => String(s).trim().toLowerCase();

// Clean a list of skills: trim, remove duplicates (any case), max 15 skills, max 40 chars each
function cleanSkills(list) {
  if (!Array.isArray(list)) return null;
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const s = String(raw).replace(/\s+/g, ' ').trim();
    if (!s || s.length > 40) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= 15) break;
  }
  return out;
}

// '' stays '', "linkedin.com/in/x" becomes "https://linkedin.com/in/x", invalid returns null
function cleanUrl(value) {
  let v = String(value).trim();
  if (!v) return '';
  if (v.length > 200) return null;
  if (!/^https?:\/\//i.test(v)) v = 'https://' + v;
  try {
    const u = new URL(v);
    if (!['http:', 'https:'].includes(u.protocol) || !u.hostname.includes('.')) return null;
    return u.toString();
  } catch (e) {
    return null;
  }
}

function overlap(a, b) {
  const set = new Set((b || []).map(norm));
  return (a || []).filter((x) => set.has(norm(x)));
}

// Reciprocal matching.
// perfect = they teach something I want AND they want something I teach (score 2)
// oneway  = only one of the two is true (score 1)
function buildMatches(me, others) {
  const out = [];
  for (const u of others) {
    const teachesWhatIWant = overlap(u.skillsOffered, me.skillsWanted);
    const wantsWhatITeach = overlap(u.skillsWanted, me.skillsOffered);
    const score = (teachesWhatIWant.length ? 1 : 0) + (wantsWhatITeach.length ? 1 : 0);
    if (score === 0) continue;
    out.push({
      id: u._id,
      fullName: u.fullName,
      city: u.city || '',
      university: u.university || '',
      skillsOffered: u.skillsOffered || [],
      skillsWanted: u.skillsWanted || [],
      teachesWhatIWant,
      wantsWhatITeach,
      matchType: score === 2 ? 'perfect' : 'oneway',
      score,
    });
  }
  out.sort(
    (a, b) =>
      b.score - a.score ||
      b.teachesWhatIWant.length + b.wantsWhatITeach.length -
        (a.teachesWhatIWant.length + a.wantsWhatITeach.length) ||
      a.fullName.localeCompare(b.fullName)
  );
  return out.slice(0, 30);
}
/* HELPERS END */

// Full user for the logged-in person (includes email)
function publicUser(user) {
  return {
    id: user._id,
    fullName: user.fullName,
    email: user.email,
    role: user.role,
    bio: user.bio || '',
    city: user.city || '',
    university: user.university || '',
    linkedin: user.linkedin || '',
    portfolio: user.portfolio || '',
    profileCompleted: !!user.profileCompleted,
    skillsOffered: user.skillsOffered || [],
    skillsWanted: user.skillsWanted || [],
  };
}

// What OTHER people may see (no email)
function profileView(user) {
  return {
    id: user._id,
    fullName: user.fullName,
    bio: user.bio || '',
    city: user.city || '',
    university: user.university || '',
    linkedin: user.linkedin || '',
    portfolio: user.portfolio || '',
    skillsOffered: user.skillsOffered || [],
    skillsWanted: user.skillsWanted || [],
    memberSince: user.createdAt,
  };
}

/* ---------- Auth middleware ---------- */
function auth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;

  if (!token) {
    return res.status(401).json({ message: 'Pehle login karein.' });
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.userId = decoded.userId;
    next();
  } catch (err) {
    return res.status(401).json({ message: 'Session expire ho gaya, dobara login karein.' });
  }
}

/* ---------- Auth routes ---------- */

// SIGN UP
app.post('/api/signup', async (req, res) => {
  try {
    const fullName = (req.body.fullName || '').trim();
    const email = (req.body.email || '').trim().toLowerCase();
    const password = req.body.password || '';

    if (!fullName || !email || !password) {
      return res.status(400).json({ message: 'Full name, email aur password zaroori hain.' });
    }
    if (!EMAIL_REGEX.test(email)) {
      return res.status(400).json({ message: 'Email ka format sahi nahi hai.' });
    }
    if (password.length < 8) {
      return res.status(400).json({ message: 'Password kam se kam 8 characters ka hona chahiye.' });
    }

    const exists = await User.findOne({ email });
    if (exists) {
      return res.status(409).json({ message: 'Yeh email pehle se registered hai!' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const newUser = await User.create({ fullName, email, password: hashedPassword });

    res.status(201).json({ message: 'Signup successful!', user: publicUser(newUser) });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ message: 'Yeh email pehle se registered hai!' });
    }
    console.error('Signup error:', err);
    res.status(500).json({ message: 'Signup mein masla aaya', error: err.message });
  }
});

// LOGIN -> returns a JWT token
app.post('/api/login', async (req, res) => {
  try {
    const email = (req.body.email || '').trim().toLowerCase();
    const password = req.body.password || '';

    if (!email || !password) {
      return res.status(400).json({ message: 'Email aur password dono likhein.' });
    }

    const user = await User.findOne({ email });
    if (!user) {
      return res.status(401).json({ message: 'Ghalat email ya password!' });
    }

    const match = await bcrypt.compare(password, user.password);
    if (!match) {
      return res.status(401).json({ message: 'Ghalat email ya password!' });
    }

    const token = jwt.sign({ userId: user._id }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ message: 'Login successful!', token, user: publicUser(user) });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ message: 'Login mein masla aaya', error: err.message });
  }
});

/* ---------- Profile routes ---------- */

// WHO AM I
app.get('/api/me', auth, async (req, res) => {
  try {
    const user = await User.findById(req.userId);
    if (!user) return res.status(404).json({ message: 'User nahi mila.' });
    res.json({ user: publicUser(user) });
  } catch (err) {
    console.error('Me error:', err);
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

// UPDATE MY PROFILE (skills, intro, links, city, university)
// First-time setup sends completeProfile: true and must include the required fields.
// Note: the frontend no longer collects CNIC / father's name / gmail (privacy decision).
app.put('/api/me', auth, async (req, res) => {
  try {
    const b = req.body || {};
    const user = await User.findById(req.userId);
    if (!user) return res.status(404).json({ message: 'User nahi mila.' });

    const update = {};

    if ('skillsOffered' in b) {
      const v = cleanSkills(b.skillsOffered);
      if (v === null) return res.status(400).json({ message: 'skillsOffered list honi chahiye.' });
      update.skillsOffered = v;
    }
    if ('skillsWanted' in b) {
      const v = cleanSkills(b.skillsWanted);
      if (v === null) return res.status(400).json({ message: 'skillsWanted list honi chahiye.' });
      update.skillsWanted = v;
    }

    if (typeof b.fullName === 'string') {
      const name = b.fullName.trim();
      if (name.length < 2 || name.length > 80) {
        return res.status(400).json({ message: 'Name 2 se 80 characters ka hona chahiye.' });
      }
      update.fullName = name;
    }

    const textFields = { bio: 500, city: 60, university: 100 };
    for (const [field, max] of Object.entries(textFields)) {
      if (typeof b[field] === 'string') update[field] = b[field].trim().slice(0, max);
    }

    for (const field of ['linkedin', 'portfolio']) {
      if (typeof b[field] === 'string') {
        const url = cleanUrl(b[field]);
        if (url === null) {
          return res.status(400).json({ message: `${field} ka link sahi nahi hai.` });
        }
        update[field] = url;
      }
    }

    // Required fields.
    // - First-time setup (completeProfile: true): everything must be present.
    // - Already-completed profile: only fields being changed are checked,
    //   so a skills-only update from the Dashboard never fails.
    const completing = b.completeProfile === true && !user.profileCompleted;
    const get = (f) => (f in update ? update[f] : user[f]);
    const missing = [];
    const need = (field, label, ok) => {
      if (completing || field in update) {
        if (!ok(get(field))) missing.push(label);
      }
    };
    need('bio', 'introduction (kam se kam 20 characters)', (v) => String(v || '').trim().length >= 20);
    need('city', 'city', (v) => String(v || '').trim());
    need('university', 'university', (v) => String(v || '').trim());
    if (completing) {
      need('linkedin', 'LinkedIn link', (v) => String(v || '').trim());
      need('portfolio', 'portfolio link', (v) => String(v || '').trim());
      if (!(get('skillsOffered') || []).length) missing.push('ek skill jo aap sikha sakte hain');
      if (!(get('skillsWanted') || []).length) missing.push('ek skill jo aap seekhna chahte hain');
    }
    if (missing.length) {
      return res.status(400).json({ message: 'Yeh zaroori hain: ' + missing.join(', ') + '.' });
    }
    if (completing) update.profileCompleted = true;

    const saved = await User.findByIdAndUpdate(
      req.userId,
      { $set: update },
      { new: true, runValidators: true }
    );

    res.json({ message: 'Profile updated!', user: publicUser(saved) });
  } catch (err) {
    console.error('Update me error:', err);
    res.status(500).json({ message: 'Profile update nahi ho saka', error: err.message });
  }
});

// PUBLIC PROFILE of another user (no email)
app.get('/api/users/:id', auth, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid user id.' });
    }
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: 'User nahi mila.' });
    res.json({ user: profileView(user) });
  } catch (err) {
    console.error('Profile error:', err);
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

/* ---------- Matching ---------- */

app.get('/api/matches', auth, async (req, res) => {
  try {
    const me = await User.findById(req.userId);
    if (!me) return res.status(404).json({ message: 'User nahi mila.' });

    // Only users who have at least one skill can be matches
    const others = await User.find({
      _id: { $ne: me._id },
      $or: [{ 'skillsOffered.0': { $exists: true } }, { 'skillsWanted.0': { $exists: true } }],
    })
      .select('fullName city university skillsOffered skillsWanted')
      .lean();

    res.json({ matches: buildMatches(me, others) });
  } catch (err) {
    console.error('Matches error:', err);
    res.status(500).json({ message: 'Matches load nahi ho sake', error: err.message });
  }
});

/* ---------- Swap requests ---------- */

// Who may get which certificate (swap must be completed).
// learner = I took the quiz my partner made. mentor = I made a quiz and my partner took it.
function certEligibility(s, iAmSender) {
  const done = s.status === 'completed';
  const iDidQuiz = iAmSender ? s.senderQuizDone : s.receiverQuizDone;
  const myQuiz = iAmSender ? s.senderQuiz : s.receiverQuiz;
  const theyDidQuiz = iAmSender ? s.receiverQuizDone : s.senderQuizDone;
  return { learner: done && !!iDidQuiz, mentor: done && !!myQuiz && !!theyDidQuiz };
}

function swapView(s, myId) {
  const iAmSender = String(s.from._id) === String(myId);
  const other = iAmSender ? s.to : s.from;
  // Contact details and session info are shared ONLY after the swap is accepted.
  const shared = s.status === 'accepted' || s.status === 'completed';
  const myQuiz = iAmSender ? s.senderQuiz : s.receiverQuiz;           // quiz I made for the other person
  const theirQuiz = iAmSender ? s.receiverQuiz : s.senderQuiz;        // quiz I must take
  const iDidQuiz = iAmSender ? s.senderQuizDone : s.receiverQuizDone;
  const theyDidQuiz = iAmSender ? s.receiverQuizDone : s.senderQuizDone;
  const cert = certEligibility(s, iAmSender);
  return {
    id: s._id,
    status: s.status,
    requestedSkill: s.requestedSkill,
    offeredSkill: s.offeredSkill,
    message: s.message,
    totalSessions: s.totalSessions || 3,
    sessionsDone: s.sessionsDone || 0,
    roadmapFrom: s.senderRoadmap || '',                    // sender's roadmap: receiver needs it to decide
    roadmapTo: shared ? s.receiverRoadmap || '' : '',      // receiver's roadmap: shared after accept
    resourceLink: shared ? s.resourceLink || '' : '',
    myQuiz: shared ? myQuiz || '' : '',
    theirQuiz: shared ? theirQuiz || '' : '',
    iDidQuiz: !!iDidQuiz,
    theyDidQuiz: !!theyDidQuiz,
    learnerCert: cert.learner,
    mentorCert: cert.mentor,
    completedAt: s.completedAt || null,
    sessionLink: shared ? s.sessionLink || '' : '',
    sessionNote: shared ? s.sessionNote || '' : '',
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    iAmSender,
    other: {
      id: other._id,
      fullName: other.fullName,
      city: other.city || '',
      university: other.university || '',
      email: shared ? other.email || '' : '',
    },
  };
}

// MY SWAPS (incoming, sent and active; the page sorts them into tabs)
app.get('/api/swaps', auth, async (req, res) => {
  try {
    const list = await SwapRequest.find({
      $or: [{ from: req.userId }, { to: req.userId }],
      status: { $in: ['pending', 'accepted', 'declined', 'completed'] },
    })
      .populate('from to', 'fullName city university email')
      .sort({ createdAt: -1 })
      .limit(100);

    const swaps = list.filter((s) => s.from && s.to).map((s) => swapView(s, req.userId));
    res.json({ swaps });
  } catch (err) {
    console.error('Swaps error:', err);
    res.status(500).json({ message: 'Swaps load nahi ho sake', error: err.message });
  }
});

// SEND A SWAP REQUEST
app.post('/api/swaps', auth, async (req, res) => {
  try {
    const { to } = req.body || {};
    const requestedSkill = String(req.body.requestedSkill || '').replace(/\s+/g, ' ').trim();
    const offeredSkill = String(req.body.offeredSkill || '').replace(/\s+/g, ' ').trim();
    const message = String(req.body.message || '').trim().slice(0, 300);

    if (!mongoose.isValidObjectId(to)) {
      return res.status(400).json({ message: 'Invalid user.' });
    }
    if (String(to) === String(req.userId)) {
      return res.status(400).json({ message: 'Aap apne aap ko request nahi bhej sakte.' });
    }
    if (!requestedSkill || !offeredSkill || requestedSkill.length > 60 || offeredSkill.length > 60) {
      return res.status(400).json({
        message: 'Dono skills zaroori hain (jo seekhni hai aur jo sikhani hai). Pehle apni skills add karein.',
      });
    }

    const roadmap = cleanUrl(String(req.body.roadmapLink || ''));
    if (!roadmap) {
      return res.status(400).json({ message: 'Proposal ke liye apne roadmap ka Google Doc link zaroori hai.' });
    }
    const weeks = Math.min(52, Math.max(1, parseInt(req.body.weeks, 10) || 3));

    const target = await User.findById(to);
    if (!target) return res.status(404).json({ message: 'User nahi mila.' });

    // one pending/active swap at a time between the same two people
    const existing = await SwapRequest.findOne({
      status: { $in: ['pending', 'accepted'] },
      $or: [
        { from: req.userId, to },
        { from: to, to: req.userId },
      ],
    });
    if (existing) {
      return res.status(409).json({ message: 'Is user ke saath pehle se ek pending ya active swap hai.' });
    }

    const swap = await SwapRequest.create({
      from: req.userId,
      to,
      requestedSkill,
      offeredSkill,
      message,
      totalSessions: weeks,
      senderRoadmap: roadmap,
    });

    res.status(201).json({ message: 'Swap request sent!', swap: { id: swap._id, status: swap.status } });
  } catch (err) {
    console.error('Create swap error:', err);
    res.status(500).json({ message: 'Request nahi ja saki', error: err.message });
  }
});

// RESPOND: accept / decline (receiver), cancel (sender), complete (either, once accepted)
app.patch('/api/swaps/:id', auth, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid swap id.' });
    }
    const swap = await SwapRequest.findById(req.params.id);
    if (!swap) return res.status(404).json({ message: 'Swap nahi mila.' });

    const me = String(req.userId);
    const isReceiver = String(swap.to) === me;
    const isSender = String(swap.from) === me;
    if (!isReceiver && !isSender) {
      return res.status(403).json({ message: 'Yeh swap aapka nahi hai.' });
    }

    const action = String((req.body || {}).action || '');

    // SESSION DETAILS: either person can set the meeting link and a short note (accepted swaps only)
    if (action === 'details') {
      if (swap.status !== 'accepted') {
        return res.status(409).json({ message: 'Session link sirf active swap ke liye set ho sakta hai.' });
      }
      const b = req.body || {};
      if (typeof b.sessionLink === 'string') {
        const link = cleanUrl(b.sessionLink);
        if (link === null) {
          return res.status(400).json({ message: 'Session link sahi nahi hai. Google Meet, Zoom ya WhatsApp ka poora link paste karein.' });
        }
        swap.sessionLink = link;
      }
      if (typeof b.resourceLink === 'string') {
        const rl = cleanUrl(b.resourceLink);
        if (rl === null) {
          return res.status(400).json({ message: 'Google Drive link sahi nahi hai. Poora link paste karein.' });
        }
        swap.resourceLink = rl;
      }
      if (typeof b.sessionNote === 'string') {
        swap.sessionNote = b.sessionNote.replace(/\s+/g, ' ').trim().slice(0, 200);
      }
      await swap.save();
      return res.json({ message: 'Session details saved!', sessionLink: swap.sessionLink, sessionNote: swap.sessionNote });
    }

    // QUIZ: save the Google Form I made for my partner (accepted or completed swaps)
    if (action === 'quiz') {
      if (!['accepted', 'completed'].includes(swap.status)) {
        return res.status(409).json({ message: `Yeh swap ab ${swap.status} hai.` });
      }
      const link = cleanUrl(String((req.body || {}).quizLink || ''));
      if (!link) {
        return res.status(400).json({ message: 'Google Form ka poora link paste karein.' });
      }
      if (isSender) {
        swap.senderQuiz = link;
        swap.receiverQuizDone = false; // a new quiz means my partner takes it again
      } else {
        swap.receiverQuiz = link;
        swap.senderQuizDone = false;
      }
      await swap.save();
      return res.json({ message: 'Quiz link saved!' });
    }

    // QUIZ DONE: I took the quiz my partner made (honor system: the Google Form is the proof)
    if (action === 'quizdone') {
      if (!['accepted', 'completed'].includes(swap.status)) {
        return res.status(409).json({ message: `Yeh swap ab ${swap.status} hai.` });
      }
      const theirQuiz = isSender ? swap.receiverQuiz : swap.senderQuiz;
      if (!theirQuiz) {
        return res.status(409).json({ message: 'Pehle dosre bande ka quiz link aana chahiye.' });
      }
      if (isSender) swap.senderQuizDone = true;
      else swap.receiverQuizDone = true;
      await swap.save();
      return res.json({ message: 'Quiz marked as done!' });
    }

    // ADD A WEEK: either person can extend the plan by one week (accepted swaps only)
    if (action === 'extend') {
      if (swap.status !== 'accepted') {
        return res.status(409).json({ message: `Yeh swap ab ${swap.status} hai.` });
      }
      swap.totalSessions = Math.min(52, (swap.totalSessions || 3) + 1);
      await swap.save();
      return res.json({ message: 'Week added!', totalSessions: swap.totalSessions });
    }

    // LOG A WEEK: either person can log one; after the last one they choose to finish or add more weeks
    if (action === 'progress') {
      if (swap.status !== 'accepted') {
        return res.status(409).json({ message: `Yeh swap ab ${swap.status} hai.` });
      }
      const total = swap.totalSessions || 3;
      swap.totalSessions = total;
      swap.sessionsDone = Math.min(total, (swap.sessionsDone || 0) + 1);
      await swap.save();
      return res.json({
        message: 'Session logged!',
        status: swap.status,
        sessionsDone: swap.sessionsDone,
        totalSessions: total,
      });
    }

    if (action === 'accept' && isReceiver && swap.status === 'pending') {
      const roadmap = cleanUrl(String((req.body || {}).roadmapLink || ''));
      if (!roadmap) {
        return res.status(400).json({ message: 'Accept karne ke liye apne roadmap ka Google Doc link dein.' });
      }
      swap.receiverRoadmap = roadmap;
    }

    const rules = {
      accept: { allowed: isReceiver, from: 'pending', to: 'accepted' },
      decline: { allowed: isReceiver, from: 'pending', to: 'declined' },
      cancel: { allowed: isSender, from: 'pending', to: 'cancelled' },
      complete: { allowed: isReceiver || isSender, from: 'accepted', to: 'completed' },
    };
    const rule = rules[action];
    if (!rule) return res.status(400).json({ message: 'Invalid action.' });
    if (!rule.allowed) return res.status(403).json({ message: 'Aap yeh action nahi kar sakte.' });
    if (swap.status !== rule.from) {
      return res.status(409).json({ message: `Yeh swap ab ${swap.status} hai.` });
    }

    swap.status = rule.to;
    if (rule.to === 'completed') swap.completedAt = new Date();
    await swap.save();
    res.json({ message: 'Updated!', status: swap.status });
  } catch (err) {
    console.error('Update swap error:', err);
    res.status(500).json({ message: 'Update nahi ho saka', error: err.message });
  }
});

/* ---------- Certificates ---------- */
// type = learner (Course Completion) or mentor (Peer Mentor Experience)
app.get('/api/certificates/:id/:type', auth, async (req, res) => {
  try {
    const { id, type } = req.params;
    if (!mongoose.isValidObjectId(id) || !['learner', 'mentor'].includes(type)) {
      return res.status(400).json({ message: 'Invalid certificate.' });
    }
    const swap = await SwapRequest.findById(id).populate('from to', 'fullName');
    if (!swap || !swap.from || !swap.to) return res.status(404).json({ message: 'Swap nahi mila.' });

    const iAmSender = String(swap.from._id) === String(req.userId);
    const iAmReceiver = String(swap.to._id) === String(req.userId);
    if (!iAmSender && !iAmReceiver) return res.status(403).json({ message: 'Yeh swap aapka nahi hai.' });

    const cert = certEligibility(swap, iAmSender);
    if (!cert[type]) {
      return res.status(403).json({
        message: type === 'learner'
          ? 'Certificate tab milega jab swap complete ho aur aap partner ka quiz de dein.'
          : 'Certificate tab milega jab swap complete ho, aap apna quiz add karein aur partner use de de.',
      });
    }

    const me = iAmSender ? swap.from : swap.to;
    const partner = iAmSender ? swap.to : swap.from;
    const learnSkill = iAmSender ? swap.requestedSkill : swap.offeredSkill;
    const teachSkill = iAmSender ? swap.offeredSkill : swap.requestedSkill;

    res.json({
      certificate: {
        type,
        code: 'HB-' + String(swap._id).slice(-8).toUpperCase() + (type === 'learner' ? '-L' : '-M'),
        recipient: me.fullName,
        partner: partner.fullName,
        skill: type === 'learner' ? learnSkill : teachSkill,
        weeks: swap.totalSessions || 3,
        startedAt: swap.createdAt,
        completedAt: swap.completedAt || swap.updatedAt,
      },
    });
  } catch (err) {
    console.error('Certificate error:', err);
    res.status(500).json({ message: 'Certificate load nahi ho saka', error: err.message });
  }
});

/* ---------- Start server ---------- */
const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log(`🚀 Server chal raha hai: http://localhost:${PORT}/`);
});
