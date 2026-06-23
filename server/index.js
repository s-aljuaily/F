// index.js — سيرفر بيتنا
import "dotenv/config";
import express from "express";
import cors from "cors";
import jwt from "jsonwebtoken";
import multer from "multer";
import { createRequire } from "module";
import db from "./db.js";
import { parseAlinma, autoCategorize, enrichMerchants } from "./analyzer.js";

const require = createRequire(import.meta.url);
const pdfParse = require("pdf-parse");

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });
const JWT_SECRET = process.env.JWT_SECRET || "baitna-dev-secret-change-me";

app.use(cors());
app.use(express.json({ limit: "5mb" }));
app.use(express.static("public")); // يخدم الواجهة المبنية

// ===== تحديث فوري حقيقي (Server-Sent Events) =====
// كل عميل متصل يفتح اتصال دائم هنا. أي عملية حفظ بأي قسم تبث حدث لكل العملاء الباقين
// فيحدّثون القسم المتأثر فوراً بدون ما يحتاج المستخدم يعمل refresh بنفسه.
const sseClients = new Set();

app.get("/api/events", auth, (req, res) => {
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.flushHeaders();
  res.write(`event: connected\ndata: {}\n\n`);

  const client = { res, user: req.user.name };
  sseClients.add(client);

  // نبضة كل 25 ثانية تمنع بعض المنصات (مثل Railway) من قطع الاتصال الخامل تلقائياً
  const heartbeat = setInterval(() => { try { res.write(": ping\n\n"); } catch {} }, 25000);

  req.on("close", () => { clearInterval(heartbeat); sseClients.delete(client); });
});

// يبث حدث "تغيّر قسم X" لكل العملاء المتصلين ما عدا المرسل نفسه (هو أصلاً محدّث بياناته محلياً فوراً)
function broadcastChange(section, fromUser) {
  const payload = JSON.stringify({ section, by: fromUser, at: Date.now() });
  for (const client of sseClients) {
    if (client.user === fromUser) continue; // المرسل نفسه ما يحتاج يحدّث نفسه
    try { client.res.write(`event: change\ndata: ${payload}\n\n`); } catch {}
  }
}

// ===== مصادقة =====
function auth(req, res, next) {
  // EventSource (المستخدم بالتحديث الفوري) ما يقدر يرسل headers مخصصة، فنقبل التوكن من query أيضاً
  const token = (req.headers.authorization || "").replace("Bearer ", "") || req.query.token || "";
  try { req.user = jwt.verify(token, JWT_SECRET); next(); }
  catch { res.status(401).json({ error: "غير مصرّح" }); }
}
// حماية إضافية لإجراءات حسّاسة (مثل إعادة ضبط المنصة): فقط سليمان مسموح له
// هذا تحقق على مستوى السيرفر، مو بس إخفاء بالواجهة — حتى لو حاول أحد تجاوز الواجهة
function requireSulaiman(req, res, next) {
  if (req.user?.name !== "سليمان") return res.status(403).json({ error: "هذا الإجراء متاح لسليمان فقط" });
  next();
}

app.post("/api/login", (req, res) => {
  const { name } = req.body;
  const user = db.prepare("SELECT * FROM users WHERE name = ?").get(name);
  if (!user) return res.status(401).json({ error: "اسم غير معروف" });
  const token = jwt.sign({ id: user.id, name: user.name }, JWT_SECRET, { expiresIn: "365d" });
  res.json({ token, name: user.name });
});

// ===== الحالة المشتركة (أهداف، محاضر، فعاليات، طلعات، احتياجات، تذكيرات...) =====
app.get("/api/state/:key", auth, (req, res) => {
  const row = db.prepare("SELECT value FROM shared_state WHERE key = ?").get(req.params.key);
  res.json(row ? JSON.parse(row.value) : null);
});
app.put("/api/state/:key", auth, (req, res) => {
  db.prepare(`INSERT INTO shared_state (key, value, updated_at) VALUES (?, ?, datetime('now'))
              ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`)
    .run(req.params.key, JSON.stringify(req.body));
  broadcastChange(req.params.key, req.user.name);
  res.json({ ok: true });
});

// ===== نسخ احتياطية كاملة للمنصة =====
// إنشاء نسخة: تجمع كل shared_state + الدفتر المالي بلقطة واحدة وتحفظها بالسيرفر
app.post("/api/backups", auth, (req, res) => {
  const { label } = req.body;
  const stateRows = db.prepare("SELECT key, value FROM shared_state").all();
  const sharedState = {};
  stateRows.forEach((r) => { sharedState[r.key] = JSON.parse(r.value); });
  const ledger = db.prepare("SELECT * FROM ledger ORDER BY date").all();
  const monthMeta = {};
  db.prepare("SELECT * FROM month_meta").all().forEach((m) => (monthMeta[m.ym] = { salary: m.salary }));
  const batches = db.prepare("SELECT * FROM batches ORDER BY id DESC").all();
  const snapshot = { sharedState, ledger, monthMeta, batches, takenAt: new Date().toISOString() };
  const info = db.prepare("INSERT INTO backups (label, data, created_by) VALUES (?, ?, ?)")
    .run(label || "نسخة احتياطية", JSON.stringify(snapshot), req.user.name);
  res.json({ ok: true, id: info.lastInsertRowid, snapshot });
});

// قائمة النسخ المحفوظة على السيرفر (بدون تفاصيل البيانات، بس العناوين)
app.get("/api/backups", auth, (req, res) => {
  const rows = db.prepare("SELECT id, label, created_by, created_at FROM backups ORDER BY id DESC").all();
  res.json(rows);
});

// استرجاع نسخة محددة كاملة
app.get("/api/backups/:id", auth, (req, res) => {
  const row = db.prepare("SELECT * FROM backups WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "النسخة غير موجودة" });
  res.json({ ...row, data: JSON.parse(row.data) });
});

// ===== إعادة ضبط المنصة بالكامل (سليمان فقط — حساس جداً، يمسح كل البيانات) =====
// يحفظ نسخة احتياطية تلقائية قبل أي مسح (حماية إضافية ضد الضغط بالخطأ)
app.post("/api/reset-all", auth, requireSulaiman, (req, res) => {
  // 1) نسخة احتياطية تلقائية أولاً
  const stateRows = db.prepare("SELECT key, value FROM shared_state").all();
  const sharedState = {};
  stateRows.forEach((r) => { sharedState[r.key] = JSON.parse(r.value); });
  const ledger = db.prepare("SELECT * FROM ledger ORDER BY date").all();
  const monthMeta = {};
  db.prepare("SELECT * FROM month_meta").all().forEach((m) => (monthMeta[m.ym] = { salary: m.salary }));
  const batches = db.prepare("SELECT * FROM batches ORDER BY id DESC").all();
  const snapshot = { sharedState, ledger, monthMeta, batches, takenAt: new Date().toISOString() };
  db.prepare("INSERT INTO backups (label, data, created_by) VALUES (?, ?, ?)")
    .run(`نسخة تلقائية قبل إعادة الضبط — ${req.user.name}`, JSON.stringify(snapshot), req.user.name);

  // 2) مسح كل البيانات (عدا المستخدمين والنسخ الاحتياطية نفسها)
  db.prepare("DELETE FROM shared_state").run();
  db.prepare("DELETE FROM ledger").run();
  db.prepare("DELETE FROM month_meta").run();
  db.prepare("DELETE FROM batches").run();
  db.prepare("DELETE FROM merchant_memory").run();

  broadcastChange("__reset__", req.user.name); // علامة خاصة: الطرف الثاني يعيد تحميل الصفحة كاملة
  res.json({ ok: true });
});

// ===== الدفتر المالي =====
app.get("/api/ledger", auth, (req, res) => {
  const rows = db.prepare("SELECT * FROM ledger ORDER BY date").all();
  const meta = {};
  db.prepare("SELECT * FROM month_meta").all().forEach((m) => (meta[m.ym] = { salary: m.salary }));
  const batches = db.prepare("SELECT * FROM batches ORDER BY id DESC").all();
  res.json({ ledger: rows, monthMeta: meta, batches });
});

app.put("/api/month-salary", auth, (req, res) => {
  const { ym, salary } = req.body;
  db.prepare(`INSERT INTO month_meta (ym, salary) VALUES (?, ?)
              ON CONFLICT(ym) DO UPDATE SET salary = excluded.salary`).run(ym, salary || 0);
  broadcastChange("__ledger__", req.user.name);
  res.json({ ok: true });
});

// ===== رفع كشف PDF وتحليله =====
app.post("/api/upload-statement", auth, upload.single("file"), async (req, res) => {
  try {
    const account = req.body.account || "حساب غير مسمى";
    const data = await pdfParse(req.file.buffer);
    const txns = parseAlinma(data.text);
    if (txns.length === 0) return res.status(422).json({ error: "ما تعرّفنا على معاملات. قد يكون كشف صورة أو بنك غير مدعوم." });

    // ذاكرة التصنيفات
    const mem = {};
    db.prepare("SELECT * FROM merchant_memory").all().forEach((m) => (mem[m.mkey] = { cat: m.cat, ar: m.ar }));

    // تصنيف مبدئي + جمع الغامض
    const enriched = txns.map((t) => {
      const key = t.descr.toLowerCase().slice(0, 24);
      const cat = autoCategorize(t.descr, mem);
      const ar = mem[key]?.ar || null;
      return { ...t, key, cat, ar };
    });
    const unknown = [...new Set(enriched.filter((t) => !t.cat && t.amount > 0).map((t) => t.descr))];

    // الطبقة الثالثة: بحث/ترجمة بالذكاء الاصطناعي
    const ai = await enrichMerchants(unknown.slice(0, 40));
    const aiMap = {};
    ai.forEach((a) => { aiMap[a.name.toLowerCase().slice(0, 24)] = a; });
    enriched.forEach((t) => {
      const a = aiMap[t.key];
      if (a) { t.ar = t.ar || a.ar; t.cat = t.cat || a.cat; }
    });

    res.json({ account, txns: enriched });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "تعذّر تحليل الملف" });
  }
});

// حفظ المعاملات بعد المراجعة
app.post("/api/save-statement", auth, (req, res) => {
  const { account, fileName, txns } = req.body;
  const batchId = Date.now();
  const insert = db.prepare("INSERT INTO ledger (batch_id, date, ym, descr, ar, cat, amount, account) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  const insertMem = db.prepare(`INSERT INTO merchant_memory (mkey, cat, ar) VALUES (?, ?, ?)
                                 ON CONFLICT(mkey) DO UPDATE SET cat = excluded.cat, ar = excluded.ar`);
  const tx = db.transaction(() => {
    txns.forEach((t) => {
      insert.run(batchId, t.date, t.ym, t.descr, t.ar || "", t.cat || "أخرى", t.amount, account);
      const key = t.descr.toLowerCase().slice(0, 24);
      if (t.cat) insertMem.run(key, t.cat, t.ar || "");
    });
    db.prepare("INSERT INTO batches (id, account, file_name, count, saved_at) VALUES (?, ?, ?, ?, date('now'))")
      .run(batchId, account, fileName || "", txns.length);
  });
  tx();
  broadcastChange("__ledger__", req.user.name);
  res.json({ ok: true, batchId });
});

// تعديل تصنيف/اسم معاملة (يحدّث الذاكرة)
app.put("/api/txn/:id", auth, (req, res) => {
  const { cat, ar } = req.body;
  const row = db.prepare("SELECT * FROM ledger WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "غير موجود" });
  db.prepare("UPDATE ledger SET cat = ?, ar = ? WHERE id = ?").run(cat || row.cat, ar || row.ar, req.params.id);
  const key = row.descr.toLowerCase().slice(0, 24);
  db.prepare(`INSERT INTO merchant_memory (mkey, cat, ar) VALUES (?, ?, ?)
              ON CONFLICT(mkey) DO UPDATE SET cat = excluded.cat, ar = excluded.ar`).run(key, cat || row.cat, ar || row.ar);
  res.json({ ok: true });
});

// ===== Google Calendar (تذكيرات) =====
app.post("/api/calendar/add", auth, async (req, res) => {
  if (!process.env.GOOGLE_CLIENT_EMAIL) return res.status(501).json({ error: "Google Calendar غير مهيّأ" });
  try {
    const { google } = await import("googleapis");
    const jwtClient = new google.auth.JWT(
      process.env.GOOGLE_CLIENT_EMAIL, null,
      (process.env.GOOGLE_PRIVATE_KEY || "").replace(/\\n/g, "\n"),
      ["https://www.googleapis.com/auth/calendar"]
    );
    await jwtClient.authorize();
    const cal = google.calendar({ version: "v3", auth: jwtClient });
    const { title, date } = req.body;
    await cal.events.insert({
      calendarId: process.env.GOOGLE_CALENDAR_ID || "primary",
      requestBody: { summary: title, start: { date }, end: { date } },
    });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== استرجاع نسخة احتياطية وتطبيقها على المنصة =====
// يأخذ snapshot كامل (من ملف JSON محلي أو من نسخة محفوظة بالسيرفر) ويطبّقه
app.post("/api/restore", auth, requireSulaiman, (req, res) => {
  const { snapshot } = req.body;
  if (!snapshot) return res.status(400).json({ error: "لا يوجد snapshot بالطلب" });

  try {
    const tx = db.transaction(() => {
      // 1) مسح البيانات الحالية أولاً
      db.prepare("DELETE FROM shared_state").run();
      db.prepare("DELETE FROM ledger").run();
      db.prepare("DELETE FROM month_meta").run();
      db.prepare("DELETE FROM batches").run();

      // 2) استرجاع shared_state (الأهداف، الاحتياجات، الفعاليات...)
      if (snapshot.sharedState) {
        const ins = db.prepare(`INSERT INTO shared_state (key, value, updated_at) VALUES (?, ?, datetime('now'))`);
        Object.entries(snapshot.sharedState).forEach(([k, v]) => {
          ins.run(k, JSON.stringify(v));
        });
      }

      // 3) استرجاع الدفتر المالي
      if (snapshot.ledger?.length) {
        const ins = db.prepare("INSERT INTO ledger (batch_id, date, ym, descr, ar, cat, amount, account) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
        snapshot.ledger.forEach((t) => {
          ins.run(t.batch_id || t.batchId || 0, t.date, t.ym, t.descr || t.desc || "", t.ar || "", t.cat || "أخرى", t.amount, t.account || "");
        });
      }

      // 4) استرجاع الرواتب الشهرية
      if (snapshot.monthMeta) {
        const ins = db.prepare(`INSERT INTO month_meta (ym, salary) VALUES (?, ?) ON CONFLICT(ym) DO UPDATE SET salary = excluded.salary`);
        Object.entries(snapshot.monthMeta).forEach(([ym, m]) => ins.run(ym, m.salary || 0));
      }

      // 5) استرجاع سجل الرفعات
      if (snapshot.batches?.length) {
        const ins = db.prepare("INSERT INTO batches (id, account, file_name, count, saved_at) VALUES (?, ?, ?, ?, ?)");
        snapshot.batches.forEach((b) => ins.run(b.id, b.account, b.file_name || b.fileName || "", b.count, b.saved_at || b.savedAt || ""));
      }
    });
    tx();

    // 6) إشعار فوري للطرفين بإعادة التحميل
    broadcastChange("__reset__", req.user.name);
    res.json({ ok: true });
  } catch (e) {
    console.error("خطأ بالاسترجاع:", e);
    res.status(500).json({ error: e.message });
  }
});

// أي مسار غير API يرجّع واجهة React (SPA fallback)
app.get(/^(?!\/api).*/, (req, res) => {
  res.sendFile("index.html", { root: "public" });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`✓ بيتنا يعمل على المنفذ ${PORT}`));
