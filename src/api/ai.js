"use strict";

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Faqat POST so‘rovi qabul qilinadi." });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return res.status(503).json({ error: "GEMINI_API_KEY Vercel’da sozlanmagan." });

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    let prompt = "";
    if (body.mode === "chat") {
      if (!String(body.message || "").trim()) return res.status(400).json({ error: "Xabar bo‘sh." });
      prompt = [
        "Sen BRUZ AI yordamchisisan. O‘zbek tilida qisqa, aniq va foydali javob ber.",
        body.context ? "Kontekst: " + body.context : "",
        "Foydalanuvchi: " + body.message
      ].filter(Boolean).join("\n\n");
    } else {
      if (!String(body.topic || "").trim()) return res.status(400).json({ error: "Video mavzusini kiriting." });
      prompt = [
        "Instagram Reels uchun professional ssenariy yoz.",
        "Mavzu: " + body.topic,
        "Uslub: " + (body.style || "professional"),
        "Davomiyligi: " + Number(body.duration || 30) + " soniya.",
        "Hook, kadrlar rejasi, diktor matni va qisqa captionni o‘zbek tilida ber."
      ].join("\n");
    }

    const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(apiKey), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: "BRUZ MANAGER ichidagi yordamchisan. Faqat foydali, aniq va xavfsiz javob ber." }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.7, maxOutputTokens: 1800 }
      })
    });
    const data = await response.json();
    if (!response.ok) {
      const message = data.error?.message || "Gemini API xatoligi.";
      return res.status(response.status === 429 ? 503 : 502).json({ error: message });
    }
    const text = (data.candidates || []).flatMap(c => c.content?.parts || []).map(p => p.text || "").join("\n").trim();
    if (!text) return res.status(502).json({ error: "Gemini bo‘sh javob qaytardi." });
    return res.status(200).json({ text, interactionId: null });
  } catch (error) {
    console.error("Gemini API error:", error);
    return res.status(500).json({ error: "AI so‘rovini bajarishda xatolik yuz berdi." });
  }
};
