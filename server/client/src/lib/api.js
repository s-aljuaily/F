// api.js — طبقة الاتصال بالسيرفر (تُستخدم من الواجهة)
// لو السيرفر على نفس الدومين خلّي BASE = ""، وإلا ضع رابط السيرفر.
const BASE = "";

function token() { return localStorage.getItem("baitna_token") || ""; }
function authHeaders() { return { "Content-Type": "application/json", Authorization: "Bearer " + token() }; }

// لو انتهت صلاحية الجلسة (401) نخرج المستخدم تلقائياً عشان يسجّل دخول من جديد
// بدل ما يضل يشتغل بصمت بدون أي حفظ فعلي
function handleAuthError(status) {
  if (status === 401) {
    localStorage.removeItem("baitna_token");
    localStorage.removeItem("baitna_user");
    if (typeof window !== "undefined") window.location.reload();
  }
}

async function safeFetch(url, opts) {
  const r = await fetch(url, opts);
  if (!r.ok) {
    handleAuthError(r.status);
    let msg = "تعذّر الاتصال بالسيرفر";
    try { msg = (await r.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  return r;
}

export const api = {
  async login(name) {
    const r = await fetch(BASE + "/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
    if (!r.ok) throw new Error((await r.json()).error || "فشل الدخول");
    const data = await r.json();
    localStorage.setItem("baitna_token", data.token);
    localStorage.setItem("baitna_user", data.name);
    return data;
  },
  logout() { localStorage.removeItem("baitna_token"); localStorage.removeItem("baitna_user"); },
  currentUser() { return token() ? localStorage.getItem("baitna_user") : null; },

  // حالة مشتركة
  async getState(key) {
    const r = await safeFetch(BASE + `/api/state/${key}`, { headers: authHeaders() });
    return r.json();
  },
  async putState(key, value) {
    await safeFetch(BASE + `/api/state/${key}`, { method: "PUT", headers: authHeaders(), body: JSON.stringify(value) });
  },

  // الدفتر المالي
  async getLedger() {
    const r = await safeFetch(BASE + "/api/ledger", { headers: authHeaders() });
    return r.json();
  },
  async setMonthSalary(ym, salary) {
    await safeFetch(BASE + "/api/month-salary", { method: "PUT", headers: authHeaders(), body: JSON.stringify({ ym, salary }) });
  },

  // رفع كشف
  async uploadStatement(file, account) {
    const fd = new FormData(); fd.append("file", file); fd.append("account", account);
    const r = await fetch(BASE + "/api/upload-statement", { method: "POST", headers: { Authorization: "Bearer " + token() }, body: fd });
    if (!r.ok) { handleAuthError(r.status); throw new Error((await r.json()).error || "تعذّر التحليل"); }
    return r.json();
  },
  async saveStatement(payload) {
    const r = await safeFetch(BASE + "/api/save-statement", { method: "POST", headers: authHeaders(), body: JSON.stringify(payload) });
    return r.json();
  },
  async updateTxn(id, patch) {
    await safeFetch(BASE + `/api/txn/${id}`, { method: "PUT", headers: authHeaders(), body: JSON.stringify(patch) });
  },

  // تقويم
  async addToCalendar(title, date) {
    const r = await fetch(BASE + "/api/calendar/add", { method: "POST", headers: authHeaders(), body: JSON.stringify({ title, date }) });
    return r.ok;
  },

  // نسخ احتياطية كاملة
  async createBackup(label) {
    const r = await safeFetch(BASE + "/api/backups", { method: "POST", headers: authHeaders(), body: JSON.stringify({ label }) });
    return r.json();
  },
  async listBackups() {
    const r = await safeFetch(BASE + "/api/backups", { headers: authHeaders() });
    return r.json();
  },
  async getBackup(id) {
    const r = await safeFetch(BASE + `/api/backups/${id}`, { headers: authHeaders() });
    return r.json();
  },

  // إعادة ضبط المنصة بالكامل (حساس — يأخذ نسخة احتياطية تلقائية ثم يمسح كل شي)
  async resetAll() {
    await safeFetch(BASE + "/api/reset-all", { method: "POST", headers: authHeaders() });
  },
  async restoreBackup(snapshot) {
    await safeFetch(BASE + "/api/restore", { method: "POST", headers: authHeaders(), body: JSON.stringify({ snapshot }) });
  },
};
