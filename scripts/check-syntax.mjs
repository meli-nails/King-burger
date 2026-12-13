import { readFileSync } from "node:fs";
import { Script } from "node:vm";

const files = [
  "index.html",
  "menu.html",
  "admin.html",
  "seguimiento.html",
  "delivery.html",
  "privacidad.html",
  "terminos.html",
  "supabase/functions/store-api/index.ts",
  "supabase/functions/admin-api/index.ts",
  "supabase/functions/addon-api/index.ts",
  "supabase/functions/delivery-api/index.ts",
];

let errors = 0;

for (const file of files) {
  const source = readFileSync(new URL("../" + file, import.meta.url), "utf8");
  const isHtml = file.endsWith(".html");
  const blocks = isHtml
    ? [...source.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)].map((match) => match[1])
    : [source];

  if (!blocks.length) {
    console.error("No inline scripts found:", file);
    errors++;
    continue;
  }

  blocks.forEach((code, index) => {
    try {
      new Script(code, { filename: file + (isHtml ? "#script-" + (index + 1) : "") });
      console.log("OK", file, isHtml ? "script " + (index + 1) : "source");
    } catch (error) {
      console.error("FAIL", file, isHtml ? "script " + (index + 1) : "source", error.message);
      errors++;
    }
  });
}

if (errors) process.exitCode = 1;
else console.log("All page scripts and Edge Function sources passed syntax validation.");
