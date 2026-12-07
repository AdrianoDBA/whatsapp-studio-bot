export type ParsedImportContact = {
  phone: string;
  name: string;
  birthday: string | null;
  personalNotes: string | null;
  suggestedCategory: "familiar" | "colega" | "amigo" | "cliente_vip" | "cliente" | "outro";
};

/**
 * Normalizes phone numbers into digits-only strings suitable for WhatsApp matching.
 * Strips Brazilian long-distance carrier prefixes (`0XX`, e.g. `041`, `012`) and
 * prefixes `55` automatically when a local Brazilian DDD + 8/9-digit number is given.
 */
export function normalizeBrazilianPhone(raw: string): string {
  let digits = raw.replace(/\D/g, "");
  if (digits.startsWith("00")) {
    digits = digits.slice(2);
  }
  // Brazilian carrier selection code (CSP): 0 + 2-digit carrier + DDD (2) + 8/9 digits => 13 or 14 digits
  if (digits.startsWith("0") && (digits.length === 13 || digits.length === 14)) {
    digits = digits.slice(3);
  } else if (digits.startsWith("0") && (digits.length === 11 || digits.length === 12)) {
    digits = digits.slice(1);
  }
  if (digits.length === 10 || digits.length === 11) {
    digits = `55${digits}`;
  }
  return digits;
}

/**
 * Strips emojis, accents, and punctuation to compare contact names with WhatsApp profile names.
 */
export function normalizeContactNameForMatch(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extracts the 2-digit Brazilian DDD from a normalized phone string, or `null` if not a BR number.
 */
export function extractBrazilianDdd(normalizedDigits: string): string | null {
  const digits = normalizedDigits.replace(/\D/g, "");
  if (digits.startsWith("55") && (digits.length === 12 || digits.length === 13)) {
    return digits.slice(2, 4);
  }
  if (!digits.startsWith("55") && (digits.length === 10 || digits.length === 11)) {
    return digits.slice(0, 2);
  }
  return null;
}

function normalizeBirthday(raw: string | undefined): string | null {
  if (!raw) return null;
  const clean = raw.trim();
  const isoMatch = clean.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  const compactMatch = clean.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compactMatch) return `${compactMatch[1]}-${compactMatch[2]}-${compactMatch[3]}`;
  return null;
}

function inferCategoryFromHint(hint: string): ParsedImportContact["suggestedCategory"] {
  const h = hint.toLowerCase();
  if (/famil|casa|parente|mae|mãe|pai|irm[aã]|espos|marido|filh|ti[oa]|primo|av[oó]/.test(h)) {
    return "familiar";
  }
  if (/amig|turma|futebol/.test(h)) {
    return "amigo";
  }
  if (/coleg|trabalho|equipe|facul|escritorio|escritório|parceir/.test(h)) {
    return "colega";
  }
  if (/vip/.test(h)) {
    return "cliente_vip";
  }
  return "outro";
}

function decodeQuotedPrintableUtf8(value: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === "=" && i + 2 < value.length && /^[0-9A-Fa-f]{2}$/.test(value.slice(i + 1, i + 3))) {
      bytes.push(Number.parseInt(value.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      const encoded = Buffer.from(ch ?? "", "utf8");
      for (const b of encoded) bytes.push(b);
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

/**
 * Parses vCard (.vcf) exports from iOS, Android, macOS Contacts, or Google Contacts.
 */
export function parseVCardContacts(vcfText: string): ParsedImportContact[] {
  // Handle RFC 6350/2426 line unfolding and quoted-printable soft line breaks
  const cleanText = vcfText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const unfolded = cleanText.replace(/=\n/g, "").replace(/\n[ \t]/g, "");

  const blocks = unfolded.split(/END:VCARD/i);
  const byPhone = new Map<string, ParsedImportContact>();

  for (const block of blocks) {
    if (!/BEGIN:VCARD/i.test(block)) continue;
    const lines = block
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);

    let fullName = "";
    let structuredName = "";
    let birthday: string | null = null;
    let notes = "";
    let categoriesHint = "";
    const phones: string[] = [];

    for (const line of lines) {
      const colonIdx = line.indexOf(":");
      if (colonIdx === -1) continue;
      const rawKey = line.slice(0, colonIdx);
      const rawVal = line.slice(colonIdx + 1).trim();
      if (!rawVal) continue;

      const upperKey = rawKey.toUpperCase();
      const baseProp = (upperKey.split(";")[0] || "").replace(/^ITEM\d+\./, "");
      const decodedVal = upperKey.includes("QUOTED-PRINTABLE")
        ? decodeQuotedPrintableUtf8(rawVal)
        : rawVal.replace(/\\n/gi, " ").replace(/\\,/g, ",");

      if (baseProp === "FN" && !fullName) {
        fullName = decodedVal.trim();
      } else if (baseProp === "N" && !structuredName) {
        const parts = decodedVal
          .split(";")
          .map((p) => p.trim())
          .filter(Boolean);
        structuredName = parts.slice(0, 2).reverse().join(" ").trim() || parts.join(" ");
      } else if (baseProp === "TEL") {
        const phone = normalizeBrazilianPhone(decodedVal);
        if (phone.length >= 8) phones.push(phone);
      } else if (baseProp === "BDAY" && !birthday) {
        birthday = normalizeBirthday(decodedVal);
      } else if (baseProp === "NOTE") {
        notes = notes ? `${notes}; ${decodedVal.trim()}` : decodedVal.trim();
      } else if (baseProp === "CATEGORIES") {
        categoriesHint = `${categoriesHint} ${decodedVal}`;
      }
    }

    const finalName = fullName || structuredName;
    if (!finalName || phones.length === 0) continue;

    const category = inferCategoryFromHint(`${categoriesHint} ${notes}`);
    for (const phone of phones) {
      if (!byPhone.has(phone)) {
        byPhone.set(phone, {
          phone,
          name: finalName.slice(0, 120),
          birthday,
          personalNotes: notes ? notes.slice(0, 500) : null,
          suggestedCategory: category,
        });
      }
    }
  }

  return Array.from(byPhone.values());
}

function parseCsvMatrix(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/**
 * Parses Google Contacts CSV exports (both English and Portuguese headers).
 */
export function parseGoogleCsvContacts(csvText: string): ParsedImportContact[] {
  const clean = csvText.replace(/^\uFEFF/, "");
  const matrix = parseCsvMatrix(clean);
  const header = matrix[0]?.map((h) => h.trim().toLowerCase()) ?? [];
  if (header.length === 0) return [];

  const findCols = (patterns: RegExp[]) =>
    header
      .map((name, idx) => (patterns.some((p) => p.test(name)) ? idx : -1))
      .filter((idx) => idx >= 0);

  const nameCols = findCols([/^name$/, /^nome$/, /^first name$/, /^given name$/]);
  const lastNameCols = findCols([/^last name$/, /^family name$/, /^sobrenome$/]);
  const nickCols = findCols([/^nickname$/, /^apelido$/]);
  const phoneCols = findCols([/phone.*value/, /telefone/, /^phone$/, /^celular$/, /^whatsapp$/]);
  const bdayCols = findCols([/^birthday$/, /^anivers/]);
  const notesCols = findCols([/^notes?$/, /^observa/]);
  const groupCols = findCols([/group membership/, /^labels?$/, /^grupo/, /^categoria/]);

  const byPhone = new Map<string, ParsedImportContact>();

  for (let r = 1; r < matrix.length; r += 1) {
    const line = matrix[r] ?? [];
    const first = nameCols.map((idx) => line[idx]?.trim()).find(Boolean) || "";
    const last = lastNameCols.map((idx) => line[idx]?.trim()).find(Boolean) || "";
    const nick = nickCols.map((idx) => line[idx]?.trim()).find(Boolean) || "";
    const fullName = first.includes(last) ? first : `${first} ${last}`.trim() || nick;
    if (!fullName) continue;

    const birthday = normalizeBirthday(bdayCols.map((idx) => line[idx]?.trim()).find(Boolean));
    const notes = notesCols.map((idx) => line[idx]?.trim()).find(Boolean) || "";
    const groupHint = groupCols.map((idx) => line[idx]?.trim()).join(" ");
    const category = inferCategoryFromHint(`${groupHint} ${notes}`);

    for (const colIdx of phoneCols) {
      const cellVal = line[colIdx]?.trim() || "";
      if (!cellVal) continue;
      for (const candidate of cellVal.split(":::")) {
        const phone = normalizeBrazilianPhone(candidate);
        if (phone.length >= 8 && !byPhone.has(phone)) {
          byPhone.set(phone, {
            phone,
            name: fullName.slice(0, 120),
            birthday,
            personalNotes: notes ? notes.slice(0, 500) : null,
            suggestedCategory: category,
          });
        }
      }
    }
  }

  return Array.from(byPhone.values());
}
