// analyzer.js — تحليل كشوف البنوك + تصنيف + بحث/ترجمة الأسماء بالذكاء الاصطناعي
import Anthropic from "@anthropic-ai/sdk";

const anthropic = process.env.ANTHROPIC_API_KEY
  ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
  : null;

// ===== قواعد التصنيف (نفس الواجهة) =====
const CATEGORY_RULES = [
  ["سداد", ["account to card", "transfer", "bill payment"]],
  ["وقود", ["petromin", "sasco", "aldrees", "wafi energy", "fuel", "naft"]],
  ["صيدلية", ["pharmacy", "dawaa", "aldawaa", "nahdi"]],
  ["مغاسل", ["laundry", "saja laundries", "jabr laundry"]],
  ["سفر", ["hotel", "rockefeller", "almosafer", "travel", "warba insurance", "annabelle", "airalo", "msar gareh", "urban nuts"]],
  ["ترفيه", ["vox", "cinema", "magic planet", "parkers", "voxcinemas"]],
  ["فواتير ورقمي", ["stc", "electricity", "kahraba", "ehsan", "airports", "mobily", "zain", "likecard", "alibaba"]],
  ["مقاضي", ["panda", "lulu", "extra", "othaim", "spinneys", "aswaq", "tamimi", "carrefour", "danube"]],
  ["مطاعم وقهوة", ["subway", "coffee", "cafe", "mtaam", "mtam", "almhna", "chefz", "jahez", "keeta", "baskin", "dunkin", "shawarmer", "hardees", "pasta", "juice", "ganache", "meatful", "qhwah", "qhwt", "peacock", "plenty", "sulalat", "fraij", "daily food", "sadarah", "makulat", "canton", "tygo", "meed", "dawar", "chalawy", "sena food", "najmat", "hb alabdaa"]],
  ["منزل وتسوق", ["ikea", "saco", "abyat", "cardial", "whites", "fayendra", "apparel", "monki", "white space", "specialty", "govyy", "khotwat", "muassat", "frish", "aljedaie", "qasr alawani", "raiq", "hessa", "atlal", "jumla", "zid", "hemah", "noon"]],
  ["مواقف", ["parking"]],
];

export function autoCategorize(desc, memory = {}) {
  const d = desc.toLowerCase();
  for (const key in memory) if (d.includes(key)) return memory[key].cat;
  for (const [cat, kws] of CATEGORY_RULES) for (const kw of kws) if (d.includes(kw)) return cat;
  return null;
}

// ===== محلل الإنماء =====
export function parseAlinma(text) {
  const lines = text.split("\n");
  const txns = [];
  const dateRe = /(\d{2}\/\d{2}\/\d{4})\s+(\d{2}\/\d{2}\/\d{4})\s+(.*)/;
  for (const raw of lines) {
    const line = raw.replace(/\s+/g, " ").trim();
    const m = line.match(dateRe);
    if (!m) continue;
    const rest = m[3];
    const nums = rest.match(/-?\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|-?\d+\.\d{2}/g);
    if (!nums || nums.length === 0) continue;
    const amount = parseFloat(nums[nums.length - 1].replace(/,/g, ""));
    if (isNaN(amount) || amount === 0) continue;
    let descr = rest.replace(/\b\d{12,}\b/g, " ").replace(/-?\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?/g, " ").replace(/~+/g, " ").replace(/\s+/g, " ").trim();
    if (!descr) descr = "—";
    const p = m[1].split("/");
    txns.push({ date: m[1], ym: `${p[2]}-${p[1]}`, descr, amount });
  }
  return txns;
}

// ===== الطبقة الثالثة: بحث/ترجمة الأسماء بالذكاء الاصطناعي =====
// تأخذ قائمة أسماء غامضة وترجّع لكل واحد: الاسم العربي + التصنيف المقترح
export async function enrichMerchants(names) {
  if (!anthropic || names.length === 0) {
    return names.map((n) => ({ name: n, ar: null, cat: null }));
  }
  const prompt = `أنت خبير بالمتاجر والمطاعم السعودية. لكل اسم محل من كشف بنكي (بالإنجليزي/معرّب)، أعطني:
1) الاسم التجاري الصحيح بالعربي
2) التصنيف من: [منزل وتسوق، مقاضي، مطاعم وقهوة، سفر، فواتير ورقمي، وقود، ترفيه، صيدلية، مغاسل، مواقف، أخرى]

الأسماء:
${names.map((n, i) => `${i + 1}. ${n}`).join("\n")}

أجب بصيغة JSON فقط (مصفوفة): [{"name":"الأصلي","ar":"العربي","cat":"التصنيف"}]`;

  try {
    const res = await anthropic.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 2000,
      messages: [{ role: "user", content: prompt }],
    });
    const txt = res.content.filter((c) => c.type === "text").map((c) => c.text).join("");
    const json = txt.replace(/```json|```/g, "").trim();
    return JSON.parse(json);
  } catch (e) {
    console.error("enrichMerchants error:", e.message);
    return names.map((n) => ({ name: n, ar: null, cat: null }));
  }
}
